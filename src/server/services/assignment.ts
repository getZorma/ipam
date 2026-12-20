/**
 * `assignmentService` (AP-10): Netz ↔ Kunde, Einzel-IP ↔ Kunde, `assignment_history`.
 *
 * Regeln (Plan A §1.3, §1.4, Matrix Zeilen 16/17 – Operator darf zuweisen):
 * - Unter einem zugewiesenen Prefix gehört der gesamte Teilbaum demselben Kunden;
 *   `effective_customer_id` wird per Bereichs-Update gepflegt. Zuweisungen an andere Kunden
 *   im Teilbaum (Prefixe oder Einzel-IPs) bzw. ein anderer Kunde am Vorfahren ⇒ 409
 *   `nested_assignment`. Ein bereits einem anderen Kunden zugewiesenes Objekt ⇒ 409
 *   `assigned_to_customer` (erst entziehen).
 * - Einzel-IPs nur in Netzen, die keinem anderen Kunden gehören; nie für Gateways
 *   (409 `gateway_protected`, auch für Superadmin).
 * - Jede Änderung schreibt `assignment_history` und den Audit-Eintrag in derselben
 *   Transaktion. Sperren: Adressraum → Netzzeile → Adresse.
 * - Gleiche Zuweisung erneut bzw. Entziehen ohne Zuweisung: keine Änderung (idempotent).
 */
import 'server-only';
import { z } from 'zod';
import { containingPrefixes, parseAddress } from '../../lib/ip/core';
import { audit } from '../audit';
import { requirePermission } from '../authz/can';
import type { Actor } from '../authz/types';
import { visibilityFor } from '../authz/visibility';
import type { AddressStaffDto } from '../contracts/addresses';
import type {
  AssignInput,
  AssignmentCustomerDto,
  AssignmentDtoFor,
  AssignmentHistoryQuery,
  AssignmentService,
  AssignmentStaffDto,
  CustomerAssignmentQuery,
  ReleaseAssignmentInput,
} from '../contracts/assignments';
import { type Id, PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX, type Page } from '../contracts/common';
import type { PrefixStaffDto } from '../contracts/prefixes';
import { ipToBuffer } from '../db/binary';
import { type Tx, lockAddressSpace, withTx } from '../db/tx';
import { ConflictError, ForbiddenError, GatewayProtectedError, NotFoundError } from '../errors';
import { buildPage, decodeCursor } from '../http/pagination';
import {
  type AddressView,
  type AssignmentCursor,
  type AssignmentListRow,
  type PrefixView,
  closeAssignmentHistory,
  findAddressView,
  findAssignmentsContaining,
  findContainingPrefixSiteIds,
  findForeignAssignmentsInSubtree,
  findParentPrefix,
  findPrefixView,
  insertAssignmentHistory,
  listAssignedDescendants,
  listCustomerAssignments,
  setAddressCustomer,
  setPrefixCustomer,
  setSubtreeEffectiveCustomer,
} from '../repo/assignment-repo';
import { findCustomer, lockAddress, lockPrefix, readDb } from '../repo/base';
import type { CustomerRow, PrefixRow } from '../repo/rows';

// --- DTOs ---------------------------------------------------------------------------------

const ref = (id: number | null, label: string | null) =>
  id === null ? null : { id, label: label ?? `#${id}` };

export function toPrefixStaffDto(view: PrefixView): PrefixStaffDto {
  const p = view.prefix;
  return {
    id: p.id,
    family: p.family,
    cidr: p.cidr,
    prefixLen: p.prefixLen,
    kind: p.kind,
    name: p.name,
    description: p.description,
    status: p.status,
    parentId: p.parentId,
    site: view.site,
    role: p.role,
    customer: ref(p.customerId, view.customerName),
    effectiveCustomer: ref(p.effectiveCustomerId, view.effectiveCustomerName),
    internalNote: p.internalNote,
    version: p.version,
    deletedAt: p.deletedAt?.toISOString() ?? null,
    createdAt: p.createdAt.toISOString(),
    createdBy: p.createdBy,
    updatedAt: p.updatedAt.toISOString(),
    updatedBy: p.updatedBy,
  };
}

export function toAddressStaffDto(view: AddressView): AddressStaffDto {
  const a = view.address;
  return {
    id: a.id,
    networkId: a.prefixId,
    family: a.family,
    address: a.addressText,
    status: a.status,
    hostname: a.hostname,
    description: a.description,
    mac: a.mac,
    gatewayRole: view.gatewayRole,
    locked: a.status === 'gateway',
    assigned: a.customerId !== null,
    version: a.version,
    updatedAt: a.updatedAt.toISOString(),
    networkCidr: view.network.cidr,
    customer: ref(a.customerId, view.customerName),
    staffLocked: a.staffLocked,
    internalNote: a.internalNote,
    createdAt: a.createdAt.toISOString(),
    createdBy: a.createdBy,
    updatedBy: a.updatedBy,
  };
}

export function toAssignmentCustomerDto(row: AssignmentListRow): AssignmentCustomerDto {
  // Verweise nur auf laufende Zuweisungen – ein früheres Netz gehört evtl. inzwischen anderen.
  const live = row.releasedAt === null && row.targetExists;
  return {
    id: row.id,
    targetType: row.targetType,
    family: row.family,
    range: row.rangeText,
    prefixId: live && row.targetType === 'prefix' ? row.prefixId : null,
    addressId: live && row.targetType === 'address' ? row.ipAddressId : null,
    assignedAt: row.assignedAt.toISOString(),
    releasedAt: row.releasedAt?.toISOString() ?? null,
  };
}

export function toAssignmentStaffDto(row: AssignmentListRow): AssignmentStaffDto {
  return {
    id: row.id,
    targetType: row.targetType,
    family: row.family,
    range: row.rangeText,
    prefixId: row.targetExists && row.targetType === 'prefix' ? row.prefixId : null,
    addressId: row.targetExists && row.targetType === 'address' ? row.ipAddressId : null,
    assignedAt: row.assignedAt.toISOString(),
    releasedAt: row.releasedAt?.toISOString() ?? null,
    customer: { id: row.customerId, label: row.customerName },
    assignedBy: ref(row.assignedBy, row.assignedByName),
    releasedBy: ref(row.releasedBy, row.releasedByName),
    note: row.note,
  };
}

// --- Hilfen -------------------------------------------------------------------------------

/** Benutzer-ID für `*_by`-Spalten; Systemakteure (userId 0) ⇒ `null`. */
const userIdOf = (actor: Actor): number | null =>
  actor.authMethod === 'system' || actor.userId <= 0 ? null : actor.userId;

const auditEntityOf = (prefix: PrefixRow) => (prefix.kind === 'network' ? 'network' : 'prefix');

async function loadVisiblePrefix(actor: Actor, prefixId: Id): Promise<PrefixRow> {
  const view = await findPrefixView(readDb(), visibilityFor(actor), prefixId);
  if (!view || view.prefix.deletedAt) throw new NotFoundError('prefix');
  return view.prefix;
}

async function prefixDto(tx: Tx, actor: Actor, prefixId: Id): Promise<PrefixStaffDto> {
  const view = await findPrefixView(tx, visibilityFor(actor), prefixId);
  if (!view) throw new NotFoundError('prefix');
  return toPrefixStaffDto(view);
}

async function addressDto(tx: Tx, actor: Actor, addressId: Id): Promise<AddressStaffDto> {
  const view = await findAddressView(tx, visibilityFor(actor), addressId);
  if (!view) throw new NotFoundError('address');
  return toAddressStaffDto(view);
}

/** Zielkunde: muss für den Akteur sichtbar und nicht gelöscht sein (sonst 404). */
async function loadTargetCustomer(tx: Tx, actor: Actor, customerId: Id): Promise<CustomerRow> {
  const customer = await findCustomer(tx, visibilityFor(actor), customerId);
  if (!customer) throw new NotFoundError('customer');
  return customer;
}

function assertStaff(actor: Actor, permission: 'assignment.prefix' | 'assignment.address'): void {
  // Kunden haben die Rechte nicht; die Prüfung macht die Zielgruppe zusätzlich explizit.
  if (actor.type !== 'staff') throw new ForbiddenError({ details: { permission } });
}

// --- Netz ↔ Kunde -------------------------------------------------------------------------

async function assignPrefix(
  actor: Actor,
  prefixId: Id,
  input: AssignInput,
): Promise<PrefixStaffDto> {
  const visible = await loadVisiblePrefix(actor, prefixId);
  requirePermission(actor, 'assignment.prefix', {
    siteId: visible.siteId,
    customerId: visible.effectiveCustomerId,
  });
  assertStaff(actor, 'assignment.prefix');

  return withTx(async (tx) => {
    await lockAddressSpace(tx, visible.family);
    const prefix = await lockPrefix(tx, prefixId);
    if (!prefix) throw new NotFoundError('prefix');
    // Zwischen Sichtprüfung und Sperre geändert? Erneut am gesperrten Objekt prüfen.
    requirePermission(actor, 'assignment.prefix', { siteId: prefix.siteId });
    const customer = await loadTargetCustomer(tx, actor, input.customerId);

    if (prefix.customerId === customer.id) return prefixDto(tx, actor, prefix.id);
    if (prefix.customerId !== null) {
      throw new ConflictError('assigned_to_customer', {
        details: { customerId: prefix.customerId },
      });
    }
    if (prefix.effectiveCustomerId !== null && prefix.effectiveCustomerId !== customer.id) {
      throw new ConflictError('nested_assignment', {
        detail: 'Ein übergeordneter Prefix ist einem anderen Kunden zugewiesen.',
        details: { conflicts: [{ type: 'ancestor', customerId: prefix.effectiveCustomerId }] },
      });
    }
    const conflicts = await findForeignAssignmentsInSubtree(tx, prefix, customer.id);
    if (conflicts.length > 0) {
      throw new ConflictError('nested_assignment', {
        details: {
          conflicts: conflicts.map(({ type, id, label }) => ({ type, id, label })),
        },
      });
    }

    const by = userIdOf(actor);
    const now = new Date();
    await setPrefixCustomer(tx, prefix.id, customer.id, by);
    await setSubtreeEffectiveCustomer(tx, prefix, customer.id);
    await insertAssignmentHistory(tx, {
      customerId: customer.id,
      targetType: 'prefix',
      family: prefix.family,
      start: prefix.start,
      end: prefix.end,
      rangeText: prefix.cidr,
      prefixId: prefix.id,
      ipAddressId: null,
      assignedAt: now,
      assignedBy: by,
      note: input.note ?? null,
    });
    await audit.record(tx, actor, {
      action: 'assignment.prefix.assign',
      entityType: auditEntityOf(prefix),
      entityId: prefix.id,
      entityLabel: prefix.cidr,
      customerId: customer.id,
      siteId: prefix.siteId,
      diff: {
        customerId: [null, customer.id],
        customer: [null, customer.name],
        ...(input.note ? { note: [null, input.note] } : {}),
      },
    });
    return prefixDto(tx, actor, prefix.id);
  });
}

async function releasePrefix(
  actor: Actor,
  prefixId: Id,
  input: ReleaseAssignmentInput,
): Promise<PrefixStaffDto> {
  const visible = await loadVisiblePrefix(actor, prefixId);
  requirePermission(actor, 'assignment.prefix', {
    siteId: visible.siteId,
    customerId: visible.effectiveCustomerId,
  });
  assertStaff(actor, 'assignment.prefix');

  return withTx(async (tx) => {
    await lockAddressSpace(tx, visible.family);
    const prefix = await lockPrefix(tx, prefixId);
    if (!prefix) throw new NotFoundError('prefix');
    requirePermission(actor, 'assignment.prefix', { siteId: prefix.siteId });

    const previous = prefix.customerId;
    if (previous === null) {
      if (prefix.effectiveCustomerId !== null) {
        throw new ConflictError('nested_assignment', {
          detail: 'Die Zuweisung ist vom übergeordneten Prefix geerbt und wird dort entzogen.',
          details: { inheritedFrom: prefix.effectiveCustomerId },
        });
      }
      return prefixDto(tx, actor, prefix.id);
    }

    const by = userIdOf(actor);
    const now = new Date();
    const parent = await findParentPrefix(tx, prefix.parentId);
    const inherited = parent?.effectiveCustomerId ?? null;

    await setPrefixCustomer(tx, prefix.id, null, by);
    await setSubtreeEffectiveCustomer(tx, prefix, inherited);
    // Direkte Zuweisungen im Teilbaum behalten ihren Kunden (äußere zuerst).
    for (const descendant of await listAssignedDescendants(tx, prefix)) {
      await setSubtreeEffectiveCustomer(tx, descendant, descendant.customerId);
    }
    await closeAssignmentHistory(
      tx,
      { type: 'prefix', prefixId: prefix.id },
      { at: now, by, note: input.note ?? null },
    );
    await audit.record(tx, actor, {
      action: 'assignment.prefix.release',
      entityType: auditEntityOf(prefix),
      entityId: prefix.id,
      entityLabel: prefix.cidr,
      // Mandant zum Zeitpunkt = der bisherige (er sieht den Entzug in seinem Verlauf).
      customerId: previous,
      siteId: prefix.siteId,
      diff: {
        customerId: [previous, null],
        ...(inherited !== null ? { effectiveCustomerId: [previous, inherited] } : {}),
        ...(input.note ? { note: [null, input.note] } : {}),
      },
    });
    return prefixDto(tx, actor, prefix.id);
  });
}

// --- Einzel-IP ↔ Kunde --------------------------------------------------------------------

async function loadVisibleAddress(actor: Actor, addressId: Id): Promise<AddressView> {
  const view = await findAddressView(readDb(), visibilityFor(actor), addressId);
  if (!view) throw new NotFoundError('address');
  return view;
}

async function assignAddress(
  actor: Actor,
  addressId: Id,
  input: AssignInput,
): Promise<AddressStaffDto> {
  const visible = await loadVisibleAddress(actor, addressId);
  requirePermission(actor, 'assignment.address', {
    siteId: visible.network.siteId,
    customerId: visible.address.customerId ?? visible.network.effectiveCustomerId,
  });
  assertStaff(actor, 'assignment.address');
  if (visible.address.status === 'gateway') throw new GatewayProtectedError();

  return withTx(async (tx) => {
    await lockAddressSpace(tx, visible.address.family);
    const network = await lockPrefix(tx, visible.address.prefixId);
    if (!network) throw new NotFoundError('address');
    const address = await lockAddress(tx, addressId);
    if (!address || address.prefixId !== network.id) throw new NotFoundError('address');
    requirePermission(actor, 'assignment.address', { siteId: network.siteId });
    if (address.status === 'gateway') throw new GatewayProtectedError();
    const customer = await loadTargetCustomer(tx, actor, input.customerId);

    if (address.customerId === customer.id) return addressDto(tx, actor, address.id);
    if (address.customerId !== null) {
      throw new ConflictError('assigned_to_customer', {
        details: { customerId: address.customerId },
      });
    }
    if (network.effectiveCustomerId !== null && network.effectiveCustomerId !== customer.id) {
      throw new ConflictError('nested_assignment', {
        detail: 'Das Netz gehört einem anderen Kunden.',
        details: { conflicts: [{ type: 'network', id: network.id, label: network.cidr }] },
      });
    }

    const by = userIdOf(actor);
    const now = new Date();
    await setAddressCustomer(tx, address.id, customer.id, by);
    await insertAssignmentHistory(tx, {
      customerId: customer.id,
      targetType: 'address',
      family: address.family,
      start: address.address,
      end: address.address,
      rangeText: address.addressText,
      prefixId: null,
      ipAddressId: address.id,
      assignedAt: now,
      assignedBy: by,
      note: input.note ?? null,
    });
    await audit.record(tx, actor, {
      action: 'assignment.address.assign',
      entityType: 'address',
      entityId: address.id,
      entityLabel: address.addressText,
      customerId: customer.id,
      siteId: network.siteId,
      diff: {
        customerId: [null, customer.id],
        customer: [null, customer.name],
        ...(input.note ? { note: [null, input.note] } : {}),
      },
    });
    return addressDto(tx, actor, address.id);
  });
}

async function releaseAddress(
  actor: Actor,
  addressId: Id,
  input: ReleaseAssignmentInput,
): Promise<AddressStaffDto> {
  const visible = await loadVisibleAddress(actor, addressId);
  requirePermission(actor, 'assignment.address', {
    siteId: visible.network.siteId,
    customerId: visible.address.customerId ?? visible.network.effectiveCustomerId,
  });
  assertStaff(actor, 'assignment.address');
  if (visible.address.status === 'gateway') throw new GatewayProtectedError();

  return withTx(async (tx) => {
    await lockAddressSpace(tx, visible.address.family);
    const network = await lockPrefix(tx, visible.address.prefixId);
    if (!network) throw new NotFoundError('address');
    const address = await lockAddress(tx, addressId);
    if (!address || address.prefixId !== network.id) throw new NotFoundError('address');
    requirePermission(actor, 'assignment.address', { siteId: network.siteId });
    if (address.status === 'gateway') throw new GatewayProtectedError();

    const previous = address.customerId;
    if (previous === null) return addressDto(tx, actor, address.id);

    const by = userIdOf(actor);
    await setAddressCustomer(tx, address.id, null, by);
    await closeAssignmentHistory(
      tx,
      { type: 'address', addressId: address.id },
      { at: new Date(), by, note: input.note ?? null },
    );
    await audit.record(tx, actor, {
      action: 'assignment.address.release',
      entityType: 'address',
      entityId: address.id,
      entityLabel: address.addressText,
      customerId: previous,
      siteId: network.siteId,
      diff: {
        customerId: [previous, null],
        ...(input.note ? { note: [null, input.note] } : {}),
      },
    });
    return addressDto(tx, actor, address.id);
  });
}

// --- Abfragen -----------------------------------------------------------------------------

const cursorSchema = z.object({ at: z.iso.datetime(), id: z.number().int().positive() });

function decodeAssignmentCursor(cursor: string | undefined): AssignmentCursor | null {
  const decoded = decodeCursor(cursor, cursorSchema);
  return decoded ? { assignedAt: new Date(decoded.at), id: decoded.id } : null;
}

async function listForCustomer<A extends Actor>(
  actor: A,
  customerId: Id,
  query: CustomerAssignmentQuery,
): Promise<Page<AssignmentDtoFor<A>>> {
  const db = readDb();
  const customer = await findCustomer(db, visibilityFor(actor), customerId, {
    includeDeleted: actor.type === 'staff',
  });
  if (!customer) throw new NotFoundError('customer');
  requirePermission(actor, 'customer.read', { siteId: null, customerId: customer.id });

  const limit = Math.min(Math.max(query.limit ?? PAGE_LIMIT_DEFAULT, 1), PAGE_LIMIT_MAX);
  const rows = await listCustomerAssignments(
    db,
    customer.id,
    { targetType: query.targetType, active: query.active },
    { after: decodeAssignmentCursor(query.cursor), limit },
  );
  const toDto = (row: AssignmentListRow) =>
    (actor.type === 'staff'
      ? toAssignmentStaffDto(row)
      : toAssignmentCustomerDto(row)) as AssignmentDtoFor<A>;
  return buildPage(rows, limit, toDto, (row) => ({
    at: row.assignedAt.toISOString(),
    id: row.id,
  }));
}

async function history(actor: Actor, query: AssignmentHistoryQuery): Promise<AssignmentStaffDto[]> {
  requirePermission(actor, 'audit.read');
  if (actor.type !== 'staff') throw new ForbiddenError({ details: { permission: 'audit.read' } });

  const address = parseAddress(query.ip);
  const ip = ipToBuffer(address.family, address.value);
  const starts = [
    ...new Map(
      containingPrefixes(address).map((p) => {
        const buffer = ipToBuffer(p.family, p.start);
        return [buffer.toString('hex'), buffer] as const;
      }),
    ).values(),
  ];
  const db = readDb();

  const visibility = visibilityFor(actor);
  if (visibility.kind === 'none') return [];
  if (visibility.kind === 'sites') {
    // Standort-Scope: nur Adressen, die heute in einem Prefix eines eigenen Standorts liegen.
    const siteIds = await findContainingPrefixSiteIds(db, address.family, ip, starts);
    if (!siteIds.some((id) => id !== null && visibility.siteIds.includes(id))) return [];
  }

  const rows = await findAssignmentsContaining(
    db,
    address.family,
    ip,
    starts,
    query.at ? new Date(query.at) : undefined,
  );
  return rows.map(toAssignmentStaffDto);
}

export const assignmentService: AssignmentService = {
  assignPrefix,
  releasePrefix,
  assignAddress,
  releaseAddress,
  listForCustomer,
  history,
};
