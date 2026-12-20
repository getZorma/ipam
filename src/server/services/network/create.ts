/**
 * `createNetwork` – legt Prefix (kind = 'network'), Einstellungen und Gateways in einer
 * Transaktion an (A §2.3). Neben `editNetwork()` der einzige Weg, Gateway-Zeilen zu schreiben.
 *
 * Zwei Teile, damit `prefixService.allocate()` das Netz in seiner eigenen Transaktion – unter
 * der bereits gehaltenen Adressraum-Sperre – anlegen kann:
 *   prepareCreateNetwork()  Eingabe, Grobrechte, Begründung, Re-Auth (vor der Transaktion)
 *   createNetworkInTx()     Einordnen, Rechte am Objekt, Regeln, Schreiben, Audit
 */
import 'server-only';
import { type IpPrefix, formatPrefix, parsePrefix } from '@/lib/ip';
import { audit } from '../../audit';
import { requireRecentAuth } from '../../auth/recent-auth';
import { requirePermission } from '../../authz/can';
import type { Actor, ResourceRef } from '../../authz/types';
import { systemVisibility, visibilityFor } from '../../authz/visibility';
import { hostnameSchema } from '../../contracts/common';
import {
  type CreateNetworkInput,
  GATEWAY_REAUTH_MINUTES,
  type NetworkSettingsInput,
  type NetworkStaffDto,
  createNetworkInputSchema,
} from '../../contracts/networks';
import { ipToBuffer } from '../../db/binary';
import { withNetworkEditContext } from '../../db/network-edit-context';
import type { Tx } from '../../db/tx';
import { ConflictError, NotFoundError, ValidationError } from '../../errors';
import { findSite } from '../../repo/base';
import { insertGatewayAddress } from '../../repo/gateway-address-repo';
import {
  type GatewayValues,
  findLiveVlan,
  insertGatewayRow,
  insertNetworkSettings,
  loadNetworkState,
  replaceDhcpRanges,
  replaceDnsServers,
} from '../../repo/network-repo';
import { findPrefixRecord, insertPrefix } from '../../repo/prefix-repo';
import { planPlacement } from '../prefix/hierarchy';
import { invalid, parseInput, toBlock } from '../prefix/shared';
import { toNetworkStaffDto } from './dto';
import {
  type TargetDhcpRange,
  type TargetGateway,
  type TargetState,
  gatewayAuditValue,
  validateTarget,
} from './rules';

/** Weichen die Einstellungen vom leeren Standard ab? Dann ist zusätzlich `network.edit` nötig. */
export function hasSettings(settings: NetworkSettingsInput): boolean {
  return (
    settings.vlanId !== null ||
    settings.dnsDomain !== null ||
    settings.dnsServers.length > 0 ||
    settings.dhcpMode !== 'none' ||
    settings.dhcpNote !== null ||
    settings.dhcpRanges.length > 0
  );
}

export function gatewayValues(gateway: TargetGateway): GatewayValues {
  return {
    role: gateway.role,
    groupNo: gateway.groupNo,
    priority: gateway.priority,
    device: gateway.device,
    isDefaultRoute: gateway.isDefaultRoute,
    sort: gateway.sort,
    note: gateway.note,
  };
}

/** Gerätename als Hostname-Vorschlag der Adresszeile – nur wenn er ein gültiger Hostname ist. */
export function hostnameFromDevice(device: string | null): string | null {
  if (!device) return null;
  const parsed = hostnameSchema.safeParse(device);
  return parsed.success ? parsed.data : null;
}

export function dhcpRangeValues(family: 4 | 6, ranges: readonly TargetDhcpRange[]) {
  return ranges.map((range) => ({
    family,
    start: ipToBuffer(family, range.start),
    end: ipToBuffer(family, range.end),
    startText: range.startText,
    endText: range.endText,
    description: range.description,
  }));
}

/** Zielzustand prüfen: Eingabefehler ⇒ 400, Regelverstöße der Gateways ⇒ 409 `gateway_conflict`. */
export function requireValidTarget(network: IpPrefix, settings: NetworkSettingsInput): TargetState {
  const target = validateTarget(network, settings);
  if (target.issues.length > 0) throw new ValidationError(target.issues);
  if (target.conflicts.length > 0) {
    throw new ConflictError('gateway_conflict', {
      detail: 'Die Gateway-Liste verstößt gegen die Regeln des Netzes.',
      details: { conflicts: target.conflicts },
    });
  }
  return target;
}

/** VLAN muss existieren und zum Standort des Netzes gehören. */
export async function requireVlanOfSite(
  tx: Tx,
  vlanId: number | null,
  siteId: number | null,
): Promise<void> {
  if (vlanId === null) return;
  const vlan = await findLiveVlan(tx, vlanId);
  if (!vlan) throw invalid('settings.vlanId', 'unknown_vlan', 'VLAN nicht gefunden.');
  if (vlan.siteId !== siteId) {
    throw invalid(
      'settings.vlanId',
      'vlan_site_mismatch',
      'Das VLAN gehört nicht zum Standort des Netzes.',
    );
  }
}

/**
 * Prüfungen vor der Transaktion: strikte Eingabe, Grobrechte, und – sobald Gateways angegeben
 * sind – Pflichtbegründung und eine höchstens 15 Minuten alte Anmeldung.
 */
export function prepareCreateNetwork(actor: Actor, rawInput: unknown): CreateNetworkInput {
  const input = parseInput(createNetworkInputSchema, rawInput);
  requirePermission(actor, 'prefix.write');
  // Transfernetze entstehen nur über das VPN-Modul.
  if (input.role === 'transfer') requirePermission(actor, 'vpn.write');
  if (hasSettings(input.settings)) requirePermission(actor, 'network.edit');
  if (input.settings.gateways.length > 0) {
    requirePermission(actor, 'network.gateways');
    if (!input.reason) {
      throw invalid('reason', 'reason_required', 'Gateways verlangen eine Begründung.');
    }
    requireRecentAuth(actor, GATEWAY_REAUTH_MINUTES);
  }
  return input;
}

/**
 * Legt das Netz innerhalb einer Transaktion an, die den Adressraum der Familie bereits gesperrt
 * hat (`lockAddressSpace` als erste Anweisung – Aufgabe des Aufrufers).
 */
export async function createNetworkInTx(
  tx: Tx,
  actor: Actor,
  input: CreateNetworkInput,
): Promise<NetworkStaffDto> {
  const prefix = parsePrefix(input.cidr);
  const cidr = formatPrefix(prefix);
  const { settings } = input;

  const authorize = (resource: ResourceRef) => {
    requirePermission(actor, 'prefix.write', resource);
    if (hasSettings(settings)) requirePermission(actor, 'network.edit', resource);
    if (settings.gateways.length > 0) requirePermission(actor, 'network.gateways', resource);
  };
  const placement = await planPlacement(tx, prefix, {
    kind: 'network',
    requestedSiteId: input.siteId,
    authorize,
  });
  if (
    placement.siteId !== null &&
    placement.siteId !== placement.parent?.siteId &&
    !(await findSite(tx, visibilityFor(actor), placement.siteId))
  ) {
    throw invalid('siteId', 'unknown_site', 'Standort nicht gefunden.');
  }

  const target = requireValidTarget(prefix, settings);
  await requireVlanOfSite(tx, settings.vlanId, placement.siteId);

  const id = await insertPrefix(tx, {
    ...toBlock(prefix),
    cidr,
    kind: 'network',
    role: input.role,
    parentId: placement.parent?.id ?? null,
    siteId: placement.siteId,
    name: input.name,
    description: input.description,
    status: input.status,
    customerId: null,
    effectiveCustomerId: placement.effectiveCustomerId,
    internalNote: input.internalNote,
    createdBy: actor.userId,
    updatedBy: actor.userId,
  });
  await insertNetworkSettings(
    tx,
    id,
    {
      vlanId: settings.vlanId,
      dnsDomain: settings.dnsDomain,
      dhcpMode: settings.dhcpMode,
      dhcpNote: settings.dhcpNote,
    },
    actor.userId,
  );
  await replaceDnsServers(tx, id, settings.dnsServers);
  await replaceDhcpRanges(tx, id, dhcpRangeValues(prefix.family, target.dhcpRanges), actor.userId);

  if (target.gateways.length > 0) {
    await withNetworkEditContext(tx, async () => {
      for (const gateway of target.gateways) {
        const addressId = await insertGatewayAddress(tx, {
          networkId: id,
          family: prefix.family,
          address: ipToBuffer(prefix.family, gateway.value),
          addressText: gateway.address,
          hostname: hostnameFromDevice(gateway.device),
          actorId: actor.userId,
        });
        await insertGatewayRow(tx, id, addressId, gatewayValues(gateway), actor.userId);
      }
    });
  }

  const context = { siteId: placement.siteId, customerId: placement.effectiveCustomerId };
  const gatewayValuesForAudit = target.gateways.map(gatewayAuditValue);
  await audit.record(tx, actor, {
    action: 'network.create',
    entityType: 'network',
    entityId: id,
    entityLabel: cidr,
    ...context,
    reason: input.reason ?? null,
    diff: audit.snapshot('created', {
      cidr,
      role: input.role,
      status: input.status,
      name: input.name,
      description: input.description,
      siteId: placement.siteId,
      parentId: placement.parent?.id ?? null,
      internalNote: input.internalNote,
      vlanId: settings.vlanId,
      dnsDomain: settings.dnsDomain,
      dnsServers: settings.dnsServers,
      dhcpMode: settings.dhcpMode,
      dhcpNote: settings.dhcpNote,
      dhcpRanges: target.dhcpRanges.map((r) => ({
        start: r.startText,
        end: r.endText,
        description: r.description,
      })),
      gateways: gatewayValuesForAudit,
    }),
  });
  if (target.gateways.length > 0) {
    await audit.record(tx, actor, {
      action: 'network.gateways.update',
      entityType: 'network',
      entityId: id,
      entityLabel: cidr,
      ...context,
      reason: input.reason ?? null,
      diff: { gateways: [[], gatewayValuesForAudit] },
    });
  }

  const visibility = systemVisibility('Ergebnis des Schreibzugriffs');
  const record = await findPrefixRecord(tx, visibility, id);
  if (!record) throw new NotFoundError('network');
  return toNetworkStaffDto(actor, visibilityFor(actor), record, await loadNetworkState(tx, id));
}
