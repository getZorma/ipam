/**
 * Prefiximport (AP-16, A §3.6): Container und Netze. Geschrieben wird nur über
 * `prefixService.createContainer()` und `networkService.createNetwork()`. Zeilen mit
 * Gateway-Spalten sind fachlich „Netz bearbeiten“: Recht `network.gateways`, Begründung und
 * eine Anmeldung, die höchstens {@link GATEWAY_REAUTH_MINUTES} Minuten alt ist.
 */
import 'server-only';
import { can } from '../../authz/can';
import { visibilityFor } from '../../authz/visibility';
import { cidrStringSchema, ipAddressStringSchema } from '../../contracts/common';
import { GATEWAY_ROLES } from '../../contracts/enums';
import {
  type CreateNetworkInput,
  GATEWAY_REAUTH_MINUTES,
  createNetworkInputSchema,
} from '../../contracts/networks';
import { type CreateContainerInput, createContainerInputSchema } from '../../contracts/prefixes';
import type { ImportOptions } from '../../contracts/import-export';
import type { ParsedCsv } from '../../csv';
import { prefixToBuffers } from '../../db/binary';
import { ValidationError } from '../../errors';
import { containsAddress, parseAddress, parsePrefix } from '../../../lib/ip';
import { requireRecentAuth } from '../../auth/context';
import { readDb } from '../../repo/base';
import { findOverlappingPrefixes, findSiteByCode, findVlanByVid } from '../../repo/import-repo';
import { networkService } from '../network';
import { prefixService } from '../prefix';
import { type Evaluated, type ImportKind, failRow, okRow } from './types';

export type PrefixOp =
  | { kind: 'container'; prefixLen: number; input: CreateContainerInput }
  | { kind: 'network'; prefixLen: number; input: CreateNetworkInput; hasGateways: boolean };

const BASE_COLUMNS = [
  'cidr',
  'kind',
  'name',
  'description',
  'status',
  'site_code',
  'internal_note',
] as const;
const NETWORK_COLUMNS = [
  'vlan_vid',
  'dns_domain',
  'dns_servers',
  'dhcp_mode',
  'dhcp_ranges',
  'gateways',
] as const;
/** Spalten des Exports ohne Wirkung beim Import. */
const IGNORED_COLUMNS = [
  'role',
  'site',
  'customer_no',
  'customer',
  'effective_customer_no',
  'created_at',
  'updated_at',
] as const;

const splitList = (value: string) =>
  value
    .split('|')
    .map((part) => part.trim())
    .filter(Boolean);

type Issue = { code: string; message: string };

/** `10.0.0.1@primary|10.0.0.2@secondary` – Rolle optional (erstes Gateway = primary). */
function parseGateways(value: string): { gateways: unknown[] } | Issue {
  const gateways: unknown[] = [];
  for (const [index, part] of splitList(value).entries()) {
    const [address = '', role = index === 0 ? 'primary' : 'secondary'] = part.split('@');
    if (!(GATEWAY_ROLES as readonly string[]).includes(role.trim())) {
      return { code: 'validation_failed', message: `gateways: unbekannte Rolle „${role}“` };
    }
    const checked = ipAddressStringSchema.safeParse(address);
    if (!checked.success)
      return { code: 'validation_failed', message: `gateways: ungültige Adresse „${address}“` };
    gateways.push({ address: checked.data, role: role.trim(), isDefaultRoute: index === 0 });
  }
  return { gateways };
}

/** `10.0.0.100-10.0.0.200|…` */
function parseDhcpRanges(value: string): { ranges: unknown[] } | Issue {
  const ranges: unknown[] = [];
  for (const part of splitList(value)) {
    const [start = '', end = ''] = part.split('-').map((s) => s.trim());
    const a = ipAddressStringSchema.safeParse(start);
    const b = ipAddressStringSchema.safeParse(end);
    if (!a.success || !b.success) {
      return { code: 'validation_failed', message: `dhcp_ranges: ungültiger Bereich „${part}“` };
    }
    ranges.push({ start: a.data, end: b.data });
  }
  return { ranges };
}

const isIssue = (value: object): value is Issue => 'code' in value;

export const prefixImport: ImportKind<PrefixOp> = {
  async evaluate(actor, parsed: ParsedCsv, options: ImportOptions) {
    const allowed = new Set<string>([...BASE_COLUMNS, ...NETWORK_COLUMNS, ...IGNORED_COLUMNS]);
    const issues = parsed.headers
      .filter((h) => !allowed.has(h))
      .map((h) => ({ path: h, code: 'unknown_column', message: `Unbekannte Spalte „${h}“` }));
    if (!parsed.headers.includes('cidr')) {
      issues.push({ path: 'cidr', code: 'missing_column', message: 'Spalte „cidr“ fehlt' });
    }
    if (issues.length) throw new ValidationError(issues);

    const db = readDb();
    const visibility = visibilityFor(actor);
    const seen = new Map<string, number>();
    const results: Evaluated<PrefixOp>[] = [];

    for (const { line, values: v } of parsed.rows) {
      const label = v.cidr || null;
      const fail = (code: string, message: string, result: 'error' | 'conflict' = 'error') =>
        results.push(failRow(line, label, code, message, result));

      const cidr = cidrStringSchema.safeParse(v.cidr);
      if (!cidr.success) {
        fail('validation_failed', 'cidr: ungültig (Host-Bits müssen 0 sein)');
        continue;
      }
      const text = cidr.data;
      const prefix = parsePrefix(text);

      const hasNetworkColumns = NETWORK_COLUMNS.some((column) => v[column]);
      const kind = v.kind ? v.kind.toLowerCase() : hasNetworkColumns ? 'network' : 'container';
      if (kind !== 'container' && kind !== 'network') {
        fail('validation_failed', 'kind: erwartet container oder network');
        continue;
      }
      if (kind === 'container' && hasNetworkColumns) {
        fail('validation_failed', 'Netzspalten sind bei Containern nicht erlaubt');
        continue;
      }
      if (v.role && v.role !== 'standard') {
        fail('validation_failed', 'Transfernetze entstehen nur über das VPN-Modul');
        continue;
      }

      const firstLine = seen.get(text);
      if (firstLine !== undefined) {
        fail('duplicate', `Doppelt (Zeile ${firstLine})`, 'conflict');
        continue;
      }
      seen.set(text, line);

      let siteId: number | null = null;
      if (v.site_code) {
        const site = await findSiteByCode(db, visibility, v.site_code);
        if (!site) {
          fail('not_found', `Standort „${v.site_code}“ nicht gefunden`);
          continue;
        }
        siteId = site.id;
      }
      if (!can(actor, 'import.prefixes', { siteId })) {
        fail('forbidden', 'Keine Berechtigung für diesen Standort');
        continue;
      }

      // Konflikte mit dem Bestand (Probelauf; maßgeblich bleibt der Service beim Übernehmen).
      const { start, end } = prefixToBuffers(prefix);
      const overlapping = await findOverlappingPrefixes(db, prefix.family, start, end);
      const exact = overlapping.find(
        (o) => o.prefixLen === prefix.prefixLen && Buffer.compare(o.start, start) === 0,
      );
      if (exact) {
        fail('duplicate', 'Prefix existiert bereits', 'conflict');
        continue;
      }
      const parentNetwork = overlapping.find(
        (o) =>
          o.kind === 'network' &&
          Buffer.compare(o.start, start) <= 0 &&
          Buffer.compare(o.end, end) >= 0,
      );
      if (parentNetwork) {
        fail('prefix_parent_is_network', 'Liegt innerhalb eines Netzes', 'conflict');
        continue;
      }
      if (kind === 'network') {
        // Ein Netz darf weder in einem Netz liegen noch Prefixe enthalten oder sich mit Netzen
        // schneiden; umschließende Container sind der Normalfall.
        const nested = overlapping.some(
          (o) => Buffer.compare(o.start, start) >= 0 && Buffer.compare(o.end, end) <= 0,
        );
        if (nested || overlapping.some((o) => o.kind === 'network')) {
          fail(
            'prefix_overlap',
            nested ? 'Enthält bestehende Prefixe' : 'Überschneidet sich',
            'conflict',
          );
          continue;
        }
      }

      const common = {
        name: v.name || null,
        description: v.description || null,
        siteId,
        ...(v.status ? { status: v.status } : {}),
        internalNote: v.internal_note || null,
      };

      if (kind === 'container') {
        const input = createContainerInputSchema.safeParse({ cidr: text, ...common });
        if (!input.success) {
          const issue = input.error.issues[0];
          fail(
            'validation_failed',
            `${issue?.path.join('.') ?? ''}: ${issue?.message ?? 'ungültig'}`,
          );
          continue;
        }
        results.push(
          okRow(line, text, { kind: 'container', prefixLen: prefix.prefixLen, input: input.data }),
        );
        continue;
      }

      // Netz: Einstellungen aus den Netzspalten.
      let vlanId: number | null = null;
      if (v.vlan_vid) {
        const vid = Number(v.vlan_vid);
        const vlan = siteId && Number.isInteger(vid) ? await findVlanByVid(db, siteId, vid) : null;
        if (!vlan) {
          fail('not_found', `VLAN ${v.vlan_vid} am Standort nicht gefunden`);
          continue;
        }
        vlanId = vlan.id;
      }
      const gatewayResult = parseGateways(v.gateways ?? '');
      if (isIssue(gatewayResult)) {
        fail(gatewayResult.code, gatewayResult.message);
        continue;
      }
      const rangeResult = parseDhcpRanges(v.dhcp_ranges ?? '');
      if (isIssue(rangeResult)) {
        fail(rangeResult.code, rangeResult.message);
        continue;
      }
      const hasGateways = gatewayResult.gateways.length > 0;
      if (hasGateways) {
        if (!can(actor, 'network.gateways', { siteId })) {
          fail('forbidden', 'Gateways importieren erfordert das Recht „network.gateways“');
          continue;
        }
        if (!options.reason || options.reason.length < 5) {
          fail('validation_failed', 'Begründung für Gateway-Änderungen fehlt');
          continue;
        }
        const outside = (gatewayResult.gateways as { address: string }[]).find(
          (g) => !containsAddress(prefix, parseAddress(g.address)),
        );
        if (outside) {
          fail('address_outside_network', `Gateway ${outside.address} liegt nicht im Netz`);
          continue;
        }
      }
      const dhcpMode = v.dhcp_mode
        ? v.dhcp_mode.toLowerCase()
        : rangeResult.ranges.length
          ? 'server'
          : 'none';
      const input = createNetworkInputSchema.safeParse({
        cidr: text,
        ...common,
        ...(hasGateways ? { reason: options.reason } : {}),
        settings: {
          vlanId,
          dnsDomain: v.dns_domain || null,
          dnsServers: splitList(v.dns_servers ?? ''),
          dhcpMode,
          dhcpRanges: rangeResult.ranges,
          gateways: gatewayResult.gateways,
        },
      });
      if (!input.success) {
        const issue = input.error.issues[0];
        fail(
          'validation_failed',
          `${issue?.path.join('.') ?? ''}: ${issue?.message ?? 'ungültig'}`,
        );
        continue;
      }
      results.push(
        okRow(line, text, {
          kind: 'network',
          prefixLen: prefix.prefixLen,
          input: input.data,
          hasGateways,
        }),
      );
    }
    return results;
  },

  // Container zuerst (und größere vor kleineren), damit Netze ihren Elternprefix vorfinden.
  order: (a, b) =>
    Number(b.kind === 'container') - Number(a.kind === 'container') || a.prefixLen - b.prefixLen,

  preflight(actor, ops) {
    if (ops.some((op) => op.kind === 'network' && op.hasGateways)) {
      requireRecentAuth(actor, GATEWAY_REAUTH_MINUTES);
    }
  },

  async apply(actor, op) {
    if (op.kind === 'container') await prefixService.createContainer(actor, op.input);
    else await networkService.createNetwork(actor, op.input);
  },
};
