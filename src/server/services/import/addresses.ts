/**
 * Adressimport (AP-16, A §3.6): Zeilen werden im Probelauf gegen den aktuellen Datenstand
 * geprüft und beim Übernehmen ausschließlich über `addressService` geschrieben – Gateways
 * (`gateway_protected`) und `staff_locked` bleiben dadurch geschützt, Kunden schreiben nur in
 * eigenen Netzen und nur die Kundenfelder.
 */
import 'server-only';
import { can } from '../../authz/can';
import type { Actor } from '../../authz/types';
import { visibilityFor } from '../../authz/visibility';
import {
  type CreateAddressInput,
  type UpdateAddressInput,
  addressSchemasFor,
} from '../../contracts/addresses';
import type { ImportOptions } from '../../contracts/import-export';
import type { ParsedCsv } from '../../csv';
import { bufferToIp, ipToBuffer } from '../../db/binary';
import { NotFoundError, ValidationError } from '../../errors';
import { containsAddress, isReservedHostAddress, parseAddress } from '../../../lib/ip';
import { readDb } from '../../repo/base';
import {
  type ExistingAddress,
  findExistingAddress,
  findNetworkContaining,
  findVisibleNetwork,
  listDhcpRanges,
} from '../../repo/import-repo';
import type { PrefixRow } from '../../repo/rows';
import { addressService } from '../address';
import { type Evaluated, type ImportKind, failRow, okRow, parseBool } from './types';

export type AddressOp =
  | { kind: 'create'; networkId: number; input: CreateAddressInput }
  | { kind: 'update'; id: number; input: UpdateAddressInput }
  | { kind: 'noop' };

const SHARED_COLUMNS = ['address', 'status', 'hostname', 'description', 'mac'] as const;
const STAFF_ONLY_COLUMNS = ['staff_locked', 'internal_note'] as const;
/** Spalten des Exports, die beim Import ohne Wirkung bleiben (Rundreise Export → Import). */
const IGNORED_COLUMNS = ['network', 'site_code', 'customer_no', 'customer', 'updated_at'] as const;

function checkHeader(actor: Actor, headers: readonly string[]): void {
  const allowed = new Set<string>([
    ...SHARED_COLUMNS,
    ...IGNORED_COLUMNS,
    ...(actor.type === 'staff' ? STAFF_ONLY_COLUMNS : []),
  ]);
  const unknown = headers.filter((h) => !allowed.has(h));
  const issues = unknown.map((h) => ({
    path: h,
    code: 'unknown_column',
    message: `Unbekannte Spalte „${h}“`,
  }));
  if (!headers.includes('address')) {
    issues.push({ path: 'address', code: 'missing_column', message: 'Spalte „address“ fehlt' });
  }
  if (issues.length) throw new ValidationError(issues);
}

function toIpPrefix(network: PrefixRow) {
  return {
    family: network.family,
    start: bufferToIp(network.family, network.start),
    end: bufferToIp(network.family, network.end),
    prefixLen: network.prefixLen,
  };
}

function isReserved(network: PrefixRow, address: ReturnType<typeof parseAddress>): boolean {
  try {
    return isReservedHostAddress(toIpPrefix(network), address);
  } catch {
    // IP-Bibliothek (AP-01) noch nicht verfügbar: der Service lehnt die Adresse beim Übernehmen ab.
    return false;
  }
}

export const addressImport: ImportKind<AddressOp> = {
  async evaluate(actor, parsed: ParsedCsv, options: ImportOptions) {
    checkHeader(actor, parsed.headers);
    const db = readDb();
    const visibility = visibilityFor(actor);
    const schemas = addressSchemasFor(actor.type);

    const fixedNetwork = options.networkId
      ? await findVisibleNetwork(db, visibility, options.networkId)
      : null;
    if (options.networkId && !fixedNetwork) throw new NotFoundError('network');

    const networks = new Map<number, PrefixRow>();
    if (fixedNetwork) networks.set(fixedNetwork.id, fixedNetwork);
    const dhcp = new Map<number, { start: Buffer; end: Buffer }[]>();
    const seen = new Map<string, number>();
    const results: Evaluated<AddressOp>[] = [];

    for (const { line, values: v } of parsed.rows) {
      const label = v.address || null;
      const raw: Record<string, unknown> = { address: v.address };
      for (const [column, key] of [
        ['status', 'status'],
        ['hostname', 'hostname'],
        ['description', 'description'],
        ['mac', 'mac'],
        ['internal_note', 'internalNote'],
      ] as const) {
        if (v[column]) raw[key] = v[column];
      }
      if (v.staff_locked) {
        const flag = parseBool(v.staff_locked);
        if (flag === null) {
          results.push(failRow(line, label, 'validation_failed', 'staff_locked: ungültiger Wert'));
          continue;
        }
        raw.staffLocked = flag;
      }

      // Ebene 2 des Gateway-Schutzes: kein Import mit Status „gateway“.
      if (v.status?.toLowerCase() === 'gateway') {
        results.push(failRow(line, label, 'gateway_protected', 'Gateways werden nicht importiert'));
        continue;
      }

      const parsedInput = schemas.create.safeParse(raw);
      if (!parsedInput.success) {
        const issue = parsedInput.error.issues[0];
        results.push(
          failRow(
            line,
            label,
            'validation_failed',
            `${issue?.path.join('.') || 'address'}: ${issue?.message ?? 'ungültig'}`,
          ),
        );
        continue;
      }
      const input = parsedInput.data as CreateAddressInput;
      const text = input.address;
      const address = parseAddress(text);

      const firstLine = seen.get(text);
      if (firstLine !== undefined) {
        results.push(failRow(line, text, 'duplicate', `Doppelt (Zeile ${firstLine})`, 'conflict'));
        continue;
      }
      seen.set(text, line);

      const buffer = ipToBuffer(address.family, address.value);
      let network: PrefixRow | null =
        [...networks.values()].find(
          (n) =>
            n.family === address.family &&
            containsAddress(
              {
                family: n.family,
                start: bufferToIp(n.family, n.start),
                end: bufferToIp(n.family, n.end),
              },
              address,
            ),
        ) ?? null;
      if (!network && !fixedNetwork) {
        network = await findNetworkContaining(db, visibility, address.family, buffer);
        if (network) networks.set(network.id, network);
      }
      if (!network) {
        results.push(
          failRow(
            line,
            text,
            fixedNetwork ? 'address_outside_network' : 'not_found',
            fixedNetwork ? 'Adresse liegt nicht im Zielnetz' : 'Kein passendes Netz gefunden',
          ),
        );
        continue;
      }

      if (
        !can(actor, 'import.addresses', {
          siteId: network.siteId,
          customerId: network.effectiveCustomerId,
        })
      ) {
        results.push(failRow(line, text, 'forbidden', 'Keine Berechtigung für dieses Netz'));
        continue;
      }
      if (isReserved(network, address)) {
        results.push(failRow(line, text, 'address_reserved', 'Netz-/Broadcastadresse', 'error'));
        continue;
      }
      if (actor.type === 'customer') {
        let ranges = dhcp.get(network.id);
        if (!ranges) {
          ranges = await listDhcpRanges(db, network.id);
          dhcp.set(network.id, ranges);
        }
        if (
          ranges.some(
            (r) => Buffer.compare(r.start, buffer) <= 0 && Buffer.compare(buffer, r.end) <= 0,
          )
        ) {
          results.push(
            failRow(
              line,
              text,
              'address_in_dhcp_range',
              'Adresse liegt im DHCP-Bereich',
              'conflict',
            ),
          );
          continue;
        }
      }

      const existing: ExistingAddress | null = await findExistingAddress(
        db,
        visibility,
        address.family,
        buffer,
      );
      if (!existing) {
        results.push(okRow(line, text, { kind: 'create', networkId: network.id, input }));
        continue;
      }
      if (!existing.visible) {
        results.push(
          failRow(line, text, 'address_in_use', 'Adresse ist bereits belegt', 'conflict'),
        );
        continue;
      }
      if (existing.status === 'gateway') {
        results.push(
          failRow(line, text, 'gateway_protected', 'Gateway-Adressen sind geschützt', 'error'),
        );
        continue;
      }
      if (!options.updateExisting) {
        results.push(
          failRow(line, text, 'address_in_use', 'Adresse ist bereits vorhanden', 'conflict'),
        );
        continue;
      }
      if (actor.type === 'customer' && existing.staffLocked) {
        results.push(failRow(line, text, 'staff_locked', 'Vom Betrieb gesperrt', 'error'));
        continue;
      }
      const { address: _address, ...patch } = input;
      const provided = Object.keys(raw).filter((key) => key !== 'address');
      const trimmed = Object.fromEntries(
        Object.entries(patch).filter(([key]) => provided.includes(key)),
      );
      if (Object.keys(trimmed).length === 0) {
        results.push(okRow(line, text, { kind: 'noop' }));
        continue;
      }
      results.push(
        okRow(line, text, {
          kind: 'update',
          id: existing.id,
          input: { ...trimmed, version: existing.version } as UpdateAddressInput,
        }),
      );
    }
    return results;
  },

  async apply(actor, op) {
    if (op.kind === 'create') await addressService.create(actor, op.networkId, op.input);
    else if (op.kind === 'update') await addressService.update(actor, op.id, op.input);
  },
};
