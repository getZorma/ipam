/**
 * Adress-Service (AP-09, Plan A §1.2, §2.2 Zeilen 9–13, §2.3, §3.2, §4.2).
 *
 * Ablauf jeder Funktion: Eingabe erneut strikt prüfen → Objekt mit `Visibility` laden
 * (nicht sichtbar ⇒ 404) → Gateway-Schutz (409 `gateway_protected`, für jede Rolle) → Recht am
 * geladenen Objekt (⇒ 403) → Fachregeln → Schreiben + Audit in einer Transaktion.
 *
 * Sperren (A §1.4): Netzzeile (`lockPrefix`) → Adresszeilen. Anlegen und Belegen laufen unter
 * der Netzsperre; der UNIQUE-Index `(family, address)` fängt den Rest.
 */
import 'server-only';
import { z } from 'zod';
import {
  type IpRange,
  classifySearchInput,
  freeRanges,
  isReservedHostAddress,
  nextFreeAddresses,
  rangeSize,
  tryParseAddress,
  usableRange,
} from '../../../lib/ip';
import { audit } from '../../audit';
import { can, requirePermission } from '../../authz/can';
import type { Actor } from '../../authz/types';
import { type Visibility, visibilityFor } from '../../authz/visibility';
import {
  type AddressDtoFor,
  type AddressService,
  type AddressView,
  type AddressViewRow,
  type BulkResultDto,
  addressListQuerySchema,
  deleteAddressInputSchema,
  networkAddressQuerySchema,
  nextFreeAddressQuerySchema,
} from '../../contracts/addresses';
import type { AuditAction } from '../../contracts/audit';
import type { Id, Page } from '../../contracts/common';
import type { IpFamily } from '../../contracts/enums';
import { ipToBuffer } from '../../db/binary';
import { mapDbError } from '../../db/errors';
import { type Tx, withTx } from '../../db/tx';
import {
  ConflictError,
  ForbiddenError,
  GatewayProtectedError,
  NotFoundError,
  VersionConflictError,
} from '../../errors';
import { decodeCursor, encodeCursor } from '../../http/pagination';
import { parseOrThrow } from '../../http/problem';
import {
  type AddressNetwork,
  type AddressPatch,
  type AddressRecord,
  type AddressTextFilter,
  deleteAddressRows,
  endAddressAssignments,
  findAddressByValueTx,
  findAddressRecord,
  findAddressRecords,
  findCustomerWithAddressInNetwork,
  insertAddresses,
  listAddressRecords,
  listDhcpRanges,
  listNetworkAddressRecords,
  listOccupiedValues,
  loadAddressRecordsTx,
  lockAddresses,
  updateAddressRow,
  updateAddressRows,
} from '../../repo/address-repo';
import { findPrefix, lockPrefix, readDb } from '../../repo/base';
import type { AddressRow, NewAddressRow, PrefixRow } from '../../repo/rows';
import {
  type DtoContext,
  type WriteMode,
  STAFF_ONLY_FIELDS,
  addressResource,
  addressValue,
  auditSnapshot,
  customerIdsOf,
  dhcpRange,
  editableFields,
  formatValue,
  inAnyRange,
  isDhcpManaged,
  networkPrefix,
  networkResource,
  toDto,
  writeMode,
} from './rules';
import { type ServicePatch, serviceSchemasFor } from './schemas';

export { routeSchemasFor, serviceSchemasFor } from './schemas';

// --- Hilfen: Laden und Prüfen -----------------------------------------------------------

const hexCursorSchema = z.object({ a: z.string().regex(/^[0-9a-f]{32}$/) });
const listCursorSchema = z.object({
  f: z.union([z.literal(4), z.literal(6)]),
  a: z.string().regex(/^[0-9a-f]{32}$/),
});

function asNetwork(row: PrefixRow): AddressNetwork {
  return {
    id: row.id,
    family: row.family,
    start: row.start,
    end: row.end,
    prefixLen: row.prefixLen,
    cidr: row.cidr,
    siteId: row.siteId,
    effectiveCustomerId: row.effectiveCustomerId,
  };
}

/** Sichtbares Netz (kind = 'network') oder 404. */
async function loadNetwork(
  db: Parameters<typeof findPrefix>[0],
  visibility: Visibility,
  networkId: Id,
): Promise<AddressNetwork> {
  const row = await findPrefix(db, visibility, networkId);
  if (!row || row.kind !== 'network') throw new NotFoundError('network');
  return asNetwork(row);
}

/** Gehört das Netz einem der Kunden des Akteurs? (Betreiber: immer „eigene Sicht“.) */
function ownsNetwork(actor: Actor, network: AddressNetwork): boolean {
  if (actor.type === 'staff') return true;
  return (
    network.effectiveCustomerId != null &&
    customerIdsOf(actor).includes(network.effectiveCustomerId)
  );
}

/**
 * Leseprüfung am Netz. Kunden sehen ein geteiltes Netz nur über eine ihnen einzeln
 * zugewiesene Adresse – Objektbezug ist dann dieser Kunde.
 */
async function requireNetworkRead(actor: Actor, network: AddressNetwork): Promise<void> {
  if (actor.type === 'staff' || ownsNetwork(actor, network)) {
    requirePermission(actor, 'address.read', networkResource(network));
    return;
  }
  const customerId = await findCustomerWithAddressInNetwork(
    readDb(),
    network.id,
    customerIdsOf(actor),
  );
  if (customerId === null) throw new NotFoundError('network');
  requirePermission(actor, 'address.read', { siteId: network.siteId, customerId });
}

async function dtoContext(networkIds: readonly number[]): Promise<DtoContext> {
  const ranges = await listDhcpRanges(readDb(), [...new Set(networkIds)]);
  const map = new Map<number, IpRange[]>();
  for (const row of ranges) {
    const list = map.get(row.prefixId) ?? [];
    list.push(dhcpRange(row));
    map.set(row.prefixId, list);
  }
  return { dhcpByNetwork: map };
}

async function toDtos<A extends Actor>(
  actor: A,
  records: readonly AddressRecord[],
): Promise<AddressDtoFor<A>[]> {
  const ctx = await dtoContext(records.map((r) => r.network.id));
  return records.map((record) => toDto(actor, record, ctx));
}

function searchFilter(q: string | undefined): AddressTextFilter | undefined {
  if (!q) return undefined;
  const kind = classifySearchInput(q);
  switch (kind.kind) {
    case 'address':
      return {
        exact: {
          family: kind.address.family,
          address: ipToBuffer(kind.address.family, kind.address.value),
        },
      };
    case 'prefix':
      return {
        range: {
          family: kind.prefix.family,
          start: ipToBuffer(kind.prefix.family, kind.prefix.start),
          end: ipToBuffer(kind.prefix.family, kind.prefix.end),
        },
      };
    case 'mac':
      return { text: kind.mac };
    default:
      return { text: q };
  }
}

/** Patch-Felder, die tatsächlich gesetzt wurden. */
function presentFields(patch: ServicePatch): string[] {
  return Object.entries(patch)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
}

function toRowPatch(patch: ServicePatch): AddressPatch {
  const result: AddressPatch = {};
  if (patch.status !== undefined) result.status = patch.status;
  if (patch.hostname !== undefined) result.hostname = patch.hostname;
  if (patch.description !== undefined) result.description = patch.description;
  if (patch.mac !== undefined) result.mac = patch.mac;
  if ('staffLocked' in patch && patch.staffLocked !== undefined) {
    result.staffLocked = patch.staffLocked;
  }
  if ('internalNote' in patch && patch.internalNote !== undefined) {
    result.internalNote = patch.internalNote;
  }
  return result;
}

/** Nur Felder, deren Wert sich ändert. */
function changedFields(row: AddressRow, patch: AddressPatch): (keyof AddressPatch)[] {
  return (Object.keys(patch) as (keyof AddressPatch)[]).filter((key) => row[key] !== patch[key]);
}

interface RowProblem {
  id: Id;
  code: 'gateway_protected' | 'forbidden' | 'staff_locked' | 'address_in_dhcp_range';
}

/**
 * Prüft eine bestehende Zeile für Ändern/Freigeben. Liefert das erste Problem (Reihenfolge:
 * Gateway → Recht → `staff_locked` → DHCP (Status `dhcp` oder DHCP-Bereich) → Feldrechte) oder
 * `null`.
 */
function checkWrite(
  actor: Actor,
  record: AddressRecord,
  operation: 'update' | 'release',
  dhcp: readonly IpRange[],
  changed: readonly string[],
): { problem: RowProblem['code']; mode: WriteMode } | { problem: null; mode: WriteMode } {
  const mode = writeMode(actor, record, operation);
  if (record.address.status === 'gateway') return { problem: 'gateway_protected', mode };
  if (mode === null) return { problem: 'forbidden', mode };
  if (actor.type === 'customer') {
    if (record.address.staffLocked) return { problem: 'staff_locked', mode };
    if (isDhcpManaged(record.address, dhcp)) return { problem: 'address_in_dhcp_range', mode };
  }
  const allowed = editableFields(mode);
  if (changed.some((field) => !allowed.includes(field))) return { problem: 'forbidden', mode };
  if (
    changed.some((field) => (STAFF_ONLY_FIELDS as readonly string[]).includes(field)) &&
    !can(actor, 'address.staff_fields', addressResource(record))
  ) {
    return { problem: 'forbidden', mode };
  }
  return { problem: null, mode };
}

function throwProblem(code: RowProblem['code'], details?: Record<string, unknown>): never {
  switch (code) {
    case 'gateway_protected':
      throw new GatewayProtectedError({ details });
    case 'forbidden':
      throw new ForbiddenError({ details: { ...details, permission: 'address.write' } });
    default:
      throw new ConflictError(code, { details });
  }
}

async function recordAudit(
  tx: Tx,
  actor: Actor,
  action: AuditAction,
  address: AddressRow,
  network: AddressNetwork,
  diff: Parameters<typeof audit.record>[2]['diff'],
): Promise<void> {
  await audit.record(tx, actor, {
    action,
    entityType: 'address',
    entityId: address.id,
    entityLabel: address.addressText,
    customerId: address.customerId ?? network.effectiveCustomerId,
    siteId: network.siteId,
    diff,
  });
}

/** Netz sperren und für den Akteur sichtbar laden (erste Anweisung der Transaktion). */
async function lockVisibleNetwork(
  tx: Tx,
  visibility: Visibility,
  networkId: Id,
): Promise<AddressNetwork> {
  const locked = await lockPrefix(tx, networkId);
  if (!locked) throw new NotFoundError('network');
  return loadNetwork(tx, visibility, networkId);
}

/** Schreibrecht für neue Adressen in einem Netz (Anlegen/Belegen); Kunden nur im eigenen Netz. */
function requireNetworkWrite(
  actor: Actor,
  network: AddressNetwork,
  permission: 'address.write' | 'address.allocate',
  staffFields: boolean,
): void {
  requirePermission(actor, permission, networkResource(network));
  if (permission === 'address.allocate') {
    requirePermission(actor, 'address.write', networkResource(network));
  }
  if (staffFields) requirePermission(actor, 'address.staff_fields', networkResource(network));
}

function hasStaffFields(input: object): boolean {
  return STAFF_ONLY_FIELDS.some((field) => (input as Record<string, unknown>)[field] !== undefined);
}

function newRow(
  actor: Actor,
  network: AddressNetwork,
  family: IpFamily,
  value: bigint,
  input: {
    status: 'reserved' | 'assigned' | 'dhcp';
    hostname?: string | null;
    description?: string | null;
    mac?: string | null;
    staffLocked?: boolean;
    internalNote?: string | null;
  },
): NewAddressRow {
  return {
    family,
    address: ipToBuffer(family, value),
    addressText: formatValue(family, value),
    prefixId: network.id,
    status: input.status,
    hostname: input.hostname ?? null,
    description: input.description ?? null,
    mac: input.mac ?? null,
    customerId: null,
    staffLocked: input.staffLocked ?? false,
    internalNote: input.internalNote ?? null,
    createdBy: actor.userId,
    updatedBy: actor.userId,
  };
}

/** UNIQUE-Verletzung beim Einfügen ⇒ `address_in_use`; Trigger-Meldungen über `mapDbError`. */
function rethrowInsertError(error: unknown): never {
  const mapped = mapDbError(error);
  if (mapped?.code === 'duplicate') throw new ConflictError('address_in_use', { cause: error });
  throw mapped ?? error;
}

async function dhcpRangesOf(tx: Tx, networkId: Id): Promise<IpRange[]> {
  return (await listDhcpRanges(tx, [networkId])).map(dhcpRange);
}

// --- Service ----------------------------------------------------------------------------

export const addressService: AddressService = {
  async listInNetwork<A extends Actor>(
    actor: A,
    networkId: Id,
    rawQuery: Parameters<AddressService['listInNetwork']>[2],
  ): Promise<Page<AddressDtoFor<A>>> {
    const query = parseOrThrow(networkAddressQuerySchema, rawQuery);
    const visibility = visibilityFor(actor);
    const network = await loadNetwork(readDb(), visibility, networkId);
    await requireNetworkRead(actor, network);

    const cursor = decodeCursor(query.cursor, hexCursorSchema);
    const records = await listNetworkAddressRecords(readDb(), visibility, network.id, {
      status: query.status,
      search: searchFilter(query.q),
      after: cursor ? Buffer.from(cursor.a, 'hex') : null,
      limit: query.limit + 1,
    });
    const page = records.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: await toDtos(actor, page),
      nextCursor:
        records.length > query.limit && last
          ? encodeCursor({ a: last.address.address.toString('hex') })
          : null,
    };
  },

  async networkView<A extends Actor>(
    actor: A,
    networkId: Id,
    rawQuery: Parameters<AddressService['networkView']>[2],
  ): Promise<AddressView<AddressDtoFor<A>>> {
    const query = parseOrThrow(networkAddressQuerySchema, rawQuery);
    const visibility = visibilityFor(actor);
    const network = await loadNetwork(readDb(), visibility, networkId);
    await requireNetworkRead(actor, network);

    const cursor = decodeCursor(query.cursor, hexCursorSchema);
    const after = cursor ? Buffer.from(cursor.a, 'hex') : null;
    const records = await listNetworkAddressRecords(readDb(), visibility, network.id, {
      status: query.status,
      search: searchFilter(query.q),
      after,
      limit: query.limit + 1,
    });
    const hasMore = records.length > query.limit;
    const page = records.slice(0, query.limit);
    const dhcpRowsAll = await listDhcpRanges(readDb(), [network.id]);
    const ctx: DtoContext = {
      dhcpByNetwork: new Map([[network.id, dhcpRowsAll.map(dhcpRange)]]),
    };

    type Sortable = { start: bigint; order: number; row: AddressViewRow<AddressDtoFor<A>> };
    const rows: Sortable[] = page.map((record) => ({
      start: addressValue(record.address),
      order: 1,
      row: { type: 'address', address: toDto(actor, record, ctx) },
    }));

    // Freie Abschnitte und DHCP-Bänder nur in der vollständigen Sicht: Betrieb und Kunden im
    // eigenen Netz, ohne Filter. In geteilten Netzen verriete „frei“ fremde Belegungen.
    if (ownsNetwork(actor, network) && !query.status && !query.q) {
      const prefix = networkPrefix(network);
      const { family } = prefix;
      const windowStart = after ? addressValueOf(family, after) + 1n : prefix.start;
      const lastRecord = page.at(-1);
      const windowEnd = hasMore && lastRecord ? addressValue(lastRecord.address) : prefix.end;
      const dhcp = ctx.dhcpByNetwork.get(network.id) ?? [];
      const dhcpRows = dhcpRowsAll.filter((r) => {
        const start = dhcpRange(r).start;
        return start >= windowStart && start <= windowEnd;
      });
      for (const r of dhcpRows) {
        const range = dhcpRange(r);
        rows.push({
          start: range.start,
          order: 0,
          row: {
            type: 'dhcp_range',
            rangeId: r.id,
            start: r.startText,
            end: r.endText,
            count: rangeSize(range).toString(),
            description: r.description,
          },
        });
      }
      const usable = usableRange(prefix);
      const from = windowStart > usable.start ? windowStart : usable.start;
      const to = windowEnd < usable.end ? windowEnd : usable.end;
      if (from <= to) {
        const occupied: IpRange[] = [
          ...page.map((r) => {
            const value = addressValue(r.address);
            return { family, start: value, end: value };
          }),
          ...dhcp,
        ];
        for (const free of freeRanges({ family, start: from, end: to }, occupied)) {
          rows.push({
            start: free.start,
            order: 2,
            row: {
              type: 'free',
              start: formatValue(family, free.start),
              end: formatValue(family, free.end),
              count: rangeSize(free).toString(),
            },
          });
        }
      }
    }

    rows.sort((a, b) => (a.start === b.start ? a.order - b.order : a.start < b.start ? -1 : 1));
    const last = page.at(-1);
    return {
      rows: rows.map((r) => r.row),
      nextCursor:
        hasMore && last ? encodeCursor({ a: last.address.address.toString('hex') }) : null,
    };
  },

  async list<A extends Actor>(
    actor: A,
    rawQuery: Parameters<AddressService['list']>[1],
  ): Promise<Page<AddressDtoFor<A>>> {
    const query = parseOrThrow(addressListQuerySchema, rawQuery);
    requirePermission(actor, 'address.read');
    const visibility = visibilityFor(actor);
    const cursor = decodeCursor(query.cursor, listCursorSchema);
    const records = await listAddressRecords(readDb(), visibility, {
      status: query.status,
      siteId: query.siteId,
      customerId: query.customerId,
      assignedOnly: query.assignedOnly
        ? { customerIds: actor.type === 'customer' ? customerIdsOf(actor) : null }
        : null,
      search: searchFilter(query.q),
      after: cursor ? { family: cursor.f, address: Buffer.from(cursor.a, 'hex') } : null,
      limit: query.limit + 1,
    });
    const page = records.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: await toDtos(actor, page),
      nextCursor:
        records.length > query.limit && last
          ? encodeCursor({ f: last.address.family, a: last.address.address.toString('hex') })
          : null,
    };
  },

  async get<A extends Actor>(actor: A, id: Id): Promise<AddressDtoFor<A>> {
    const record = await findAddressRecord(readDb(), visibilityFor(actor), id);
    if (!record) throw new NotFoundError('address');
    requirePermission(actor, 'address.read', addressResource(record));
    const [dto] = await toDtos(actor, [record]);
    return dto!;
  },

  async create<A extends Actor>(
    actor: A,
    networkId: Id,
    rawInput: Parameters<AddressService['create']>[2],
  ): Promise<AddressDtoFor<A>> {
    const input = parseOrThrow(serviceSchemasFor(actor.type).create, rawInput);
    const visibility = visibilityFor(actor);
    const parsed = tryParseAddress(input.address);
    if (!parsed) throw new ConflictError('address_outside_network');

    const id = await withTx(async (tx) => {
      const network = await lockVisibleNetwork(tx, visibility, networkId);
      const prefix = networkPrefix(network);
      if (
        parsed.family !== prefix.family ||
        parsed.value < prefix.start ||
        parsed.value > prefix.end
      ) {
        throw new ConflictError('address_outside_network', {
          details: { address: input.address, network: network.cidr },
        });
      }
      const existing = await findAddressByValueTx(
        tx,
        parsed.family,
        ipToBuffer(parsed.family, parsed.value),
      );
      // Gateway-Schutz vor der Rechteprüfung: gilt für jede Rolle (A §2.3 Ebene 3).
      if (existing?.status === 'gateway') throw new GatewayProtectedError();
      requireNetworkWrite(actor, network, 'address.write', hasStaffFields(input));
      if (isReservedHostAddress(prefix, parsed)) {
        throw new ConflictError('address_reserved', { details: { address: input.address } });
      }
      if (existing)
        throw new ConflictError('address_in_use', { details: { address: input.address } });
      if (actor.type === 'customer') {
        const dhcp = await dhcpRangesOf(tx, network.id);
        if (
          inAnyRange(
            { family: parsed.family, address: ipToBuffer(parsed.family, parsed.value) },
            dhcp,
          )
        ) {
          throw new ConflictError('address_in_dhcp_range', { details: { address: input.address } });
        }
      }

      const row = newRow(actor, network, parsed.family, parsed.value, input);
      const [newId] = await insertAddresses(tx, [row]).catch(rethrowInsertError);
      const [created] = await loadAddressRecordsTx(tx, [newId!]);
      await recordAudit(
        tx,
        actor,
        'address.create',
        created!.address,
        network,
        audit.snapshot('created', auditSnapshot(created!.address)),
      );
      return newId!;
    });
    return reloadDto(actor, id);
  },

  async update<A extends Actor>(
    actor: A,
    id: Id,
    rawInput: Parameters<AddressService['update']>[2],
  ): Promise<AddressDtoFor<A>> {
    const input = parseOrThrow(serviceSchemasFor(actor.type).update, rawInput);
    const { version, ...patchInput } = input;
    const visibility = visibilityFor(actor);
    const before = await findAddressRecord(readDb(), visibility, id);
    if (!before) throw new NotFoundError('address');
    if (before.address.status === 'gateway') throw new GatewayProtectedError();
    // Frühe Rechteprüfung ohne Sperren; maßgeblich ist die Prüfung unter Sperre.
    if (writeMode(actor, before, 'update') === null) {
      throw new ForbiddenError({ details: { permission: 'address.write' } });
    }

    await withTx(async (tx) => {
      const network = await lockVisibleNetwork(tx, visibility, before.network.id);
      await lockAddresses(tx, [id]);
      const record = await findAddressRecord(tx, visibility, id);
      if (!record) throw new NotFoundError('address');
      if (record.network.id !== network.id) throw new VersionConflictError();

      const rowPatch = toRowPatch(patchInput);
      const changed = changedFields(record.address, rowPatch);
      const dhcp = await dhcpRangesOf(tx, network.id);
      const check = checkWrite(actor, record, 'update', dhcp, changed);
      if (check.problem) throwProblem(check.problem);
      if (record.address.version !== version) throw new VersionConflictError();
      if (changed.length === 0) return;

      const patch: AddressPatch = Object.fromEntries(changed.map((key) => [key, rowPatch[key]]));
      if (!(await updateAddressRow(tx, id, version, patch, actor.userId))) {
        throw new VersionConflictError();
      }
      await recordAudit(
        tx,
        actor,
        'address.update',
        record.address,
        network,
        audit.diff(record.address, patch, changed),
      );
    });
    return reloadDto(actor, id);
  },

  async release(actor, id, rawInput): Promise<void> {
    const input = parseOrThrow(deleteAddressInputSchema, rawInput);
    const visibility = visibilityFor(actor);
    const before = await findAddressRecord(readDb(), visibility, id);
    if (!before) throw new NotFoundError('address');
    if (before.address.status === 'gateway') throw new GatewayProtectedError();
    if (writeMode(actor, before, 'release') === null) {
      throw new ForbiddenError({ details: { permission: 'address.write' } });
    }

    await withTx(async (tx) => {
      const network = await lockVisibleNetwork(tx, visibility, before.network.id);
      await lockAddresses(tx, [id]);
      const record = await findAddressRecord(tx, visibility, id);
      if (!record) throw new NotFoundError('address');
      if (record.network.id !== network.id) throw new VersionConflictError();
      const dhcp = await dhcpRangesOf(tx, network.id);
      const check = checkWrite(actor, record, 'release', dhcp, []);
      if (check.problem) throwProblem(check.problem);
      if (record.address.version !== input.version) throw new VersionConflictError();

      await releaseRows(tx, actor, [record], 'address.release');
    });
  },

  async bulk(actor, rawInput): Promise<BulkResultDto> {
    const input = parseOrThrow(serviceSchemasFor(actor.type).bulk, rawInput);
    const ids = [...new Set(input.ids)];
    const visibility = visibilityFor(actor);
    const before = await findAddressRecords(readDb(), visibility, ids);
    assertAllFound(ids, before);

    return withTx(async (tx) => {
      // Sperrreihenfolge: Netzzeilen aufsteigend, dann Adresszeilen.
      const networkIds = [...new Set(before.map((r) => r.network.id))].sort((a, b) => a - b);
      for (const networkId of networkIds) await lockVisibleNetwork(tx, visibility, networkId);
      await lockAddresses(tx, ids);
      const records = await findAddressRecords(tx, visibility, ids);
      assertAllFound(ids, records);
      if (records.some((r) => !networkIds.includes(r.network.id))) throw new VersionConflictError();

      const dhcpByNetwork = new Map<number, IpRange[]>();
      for (const networkId of networkIds) {
        dhcpByNetwork.set(networkId, await dhcpRangesOf(tx, networkId));
      }

      const rowPatch = input.action === 'update' ? toRowPatch(input.patch) : {};
      const requested = input.action === 'update' ? presentFields(input.patch) : [];
      const problems: RowProblem[] = [];
      for (const record of records) {
        const check = checkWrite(
          actor,
          record,
          input.action,
          dhcpByNetwork.get(record.network.id) ?? [],
          requested,
        );
        if (check.problem) problems.push({ id: record.address.id, code: check.problem });
      }
      if (problems.length > 0) throwProblem(problems[0]!.code, { errors: problems });

      if (input.action === 'release') {
        await releaseRows(tx, actor, records, 'address.bulk_release');
        return { affected: records.length };
      }

      if (requested.length === 0) return { affected: 0 };
      const changedRecords = records.filter((r) => changedFields(r.address, rowPatch).length > 0);
      await updateAddressRows(
        tx,
        changedRecords.map((r) => r.address.id),
        rowPatch,
        actor.userId,
      );
      for (const record of changedRecords) {
        const changed = changedFields(record.address, rowPatch);
        await recordAudit(
          tx,
          actor,
          'address.bulk_update',
          record.address,
          record.network,
          audit.diff(record.address, rowPatch, changed),
        );
      }
      return { affected: changedRecords.length };
    });
  },

  async nextFree(actor, networkId, rawQuery): Promise<string[]> {
    const query = parseOrThrow(nextFreeAddressQuerySchema, rawQuery);
    const network = await loadNetwork(readDb(), visibilityFor(actor), networkId);
    requireNetworkWrite(actor, network, 'address.allocate', false);
    const free = await computeNextFree(readDb(), network, query.count);
    return free.map((value) => formatValue(network.family, value));
  },

  async allocate<A extends Actor>(
    actor: A,
    networkId: Id,
    rawInput: Parameters<AddressService['allocate']>[2],
  ): Promise<AddressDtoFor<A>[]> {
    const input = parseOrThrow(serviceSchemasFor(actor.type).allocate, rawInput);
    const visibility = visibilityFor(actor);

    const ids = await withTx(async (tx) => {
      const network = await lockVisibleNetwork(tx, visibility, networkId);
      requireNetworkWrite(actor, network, 'address.allocate', hasStaffFields(input));
      const free = await computeNextFree(tx, network, input.count);
      if (free.length < input.count) {
        throw new ConflictError('prefix_exhausted', {
          details: { requested: input.count, available: free.length },
        });
      }
      const rows = free.map((value) => newRow(actor, network, network.family, value, input));
      const newIds = await insertAddresses(tx, rows).catch(rethrowInsertError);
      const created = await loadAddressRecordsTx(tx, newIds);
      for (const record of created) {
        await recordAudit(
          tx,
          actor,
          'address.allocate',
          record.address,
          network,
          audit.snapshot('created', auditSnapshot(record.address)),
        );
      }
      return newIds;
    });

    const records = await findAddressRecords(readDb(), visibility, ids);
    const dtos = await toDtos(actor, records);
    return dtos;
  },
};

// --- interne Abläufe --------------------------------------------------------------------

function addressValueOf(family: IpFamily, buffer: Buffer): bigint {
  return addressValue({ family, address: buffer });
}

function assertAllFound(ids: readonly Id[], records: readonly AddressRecord[]): void {
  const found = new Set(records.map((r) => r.address.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length > 0) throw new NotFoundError('address', { details: { ids: missing } });
}

/** Nächste freie Adressen: überspringt belegte Zeilen (inkl. Gateways) und DHCP-Bereiche. */
async function computeNextFree(
  db: Parameters<typeof listOccupiedValues>[0],
  network: AddressNetwork,
  count: number,
): Promise<bigint[]> {
  const prefix = networkPrefix(network);
  const [occupied, ranges] = await Promise.all([
    listOccupiedValues(db, network.id),
    listDhcpRanges(db, [network.id]),
  ]);
  const values = occupied.map((buffer) => addressValueOf(prefix.family, buffer));
  return nextFreeAddresses(prefix, values, ranges.map(dhcpRange), count).map((a) => a.value);
}

/** Freigeben: hart löschen, Zuweisungshistorie beenden, Vorher-Zustand ins Audit. */
async function releaseRows(
  tx: Tx,
  actor: Actor,
  records: readonly AddressRecord[],
  action: 'address.release' | 'address.bulk_release',
): Promise<void> {
  const ids = records.map((r) => r.address.id);
  const assigned = records.filter((r) => r.address.customerId != null).map((r) => r.address.id);
  await endAddressAssignments(tx, assigned, actor.userId, new Date());
  const deleted = await deleteAddressRows(tx, ids);
  if (deleted !== ids.length) throw new VersionConflictError();
  for (const record of records) {
    await recordAudit(
      tx,
      actor,
      action,
      record.address,
      record.network,
      audit.snapshot('snapshot', auditSnapshot(record.address)),
    );
  }
}

async function reloadDto<A extends Actor>(actor: A, id: Id): Promise<AddressDtoFor<A>> {
  const record = await findAddressRecord(readDb(), visibilityFor(actor), id);
  if (!record) throw new NotFoundError('address');
  const [dto] = await toDtos(actor, [record]);
  return dto!;
}

export { resolveVersion } from './version';
