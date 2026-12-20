/**
 * `customerService` (AP-04): Kunden/Mandanten inkl. `status` (`suspended` sperrt alle
 * Kundenlogins) und `require_2fa`.
 *
 * Staff-Akteure erhalten {@link CustomerStaffDto}, Kundenakteure {@link CustomerCustomerDto}
 * (nur eigener Mandant, ohne `internalNote`, `status`, `require2fa`; fremder Kunde ⇒ 404).
 */
import 'server-only';
import { z } from 'zod';
import { audit } from '../audit';
import { sessionService } from '../auth/session-service';
import { requirePermission } from '../authz/can';
import type { Actor } from '../authz/types';
import { visibilityFor } from '../authz/visibility';
import type { Id, Page } from '../contracts/common';
import {
  type CreateCustomerInput,
  type CustomerCustomerDto,
  type CustomerDtoFor,
  type CustomerListQuery,
  type CustomerService,
  type CustomerStaffDto,
  type UpdateCustomerInput,
  createCustomerInputSchema,
} from '../contracts/customers';
import { withTx } from '../db/tx';
import { ConflictError, NotFoundError } from '../errors';
import { buildPage, decodeCursor } from '../http/pagination';
import { logger } from '../log';
import { findCustomer, readDb } from '../repo/base';
import {
  type CustomerCounts,
  customerCounts,
  customerDependencies,
  insertCustomer,
  listAllCustomers,
  listCustomers,
  liveCustomerNoTaken,
  lockCustomer,
  setCustomerDeleted,
  updateCustomer,
} from '../repo/customer-repo';
import type { CustomerRow } from '../repo/rows';
import { actorId, iso, isoOrNull, mapWriteErrors, nameCursorSchema } from './stammdaten-shared';

/**
 * Eingabe für `update`: wie `createCustomerInputSchema`, aber alle Felder optional und OHNE
 * Standardwerte. (`createCustomerInputSchema.partial()` würde `status` und `require2fa` bei
 * jedem Teil-Update auf `active`/`false` zurücksetzen – Zod 4 wendet Defaults auch in
 * optionalen Feldern an.) Route Handler und Server Actions verwenden dieses Schema.
 */
export const customerPatchSchema = z.strictObject({
  customerNo: createCustomerInputSchema.shape.customerNo.optional(),
  name: createCustomerInputSchema.shape.name.optional(),
  status: createCustomerInputSchema.shape.status.unwrap().optional(),
  contactEmail: createCustomerInputSchema.shape.contactEmail,
  require2fa: z.boolean().optional(),
  internalNote: createCustomerInputSchema.shape.internalNote,
});

export function toCustomerCustomerDto(row: CustomerRow): CustomerCustomerDto {
  return { id: row.id, customerNo: row.customerNo, name: row.name };
}

export function toCustomerStaffDto(row: CustomerRow, counts?: CustomerCounts): CustomerStaffDto {
  return {
    ...toCustomerCustomerDto(row),
    status: row.status,
    contactEmail: row.contactEmail,
    require2fa: row.require2fa,
    internalNote: row.internalNote,
    ...(counts && {
      prefixCount: counts.prefixCount,
      addressCount: counts.addressCount,
      userCount: counts.userCount,
    }),
    deletedAt: isoOrNull(row.deletedAt),
    createdAt: iso(row.createdAt),
    createdBy: row.createdBy,
    updatedAt: iso(row.updatedAt),
    updatedBy: row.updatedBy,
  };
}

function dtoFor<A extends Actor>(
  actor: A,
  row: CustomerRow,
  counts?: CustomerCounts,
): CustomerDtoFor<A> {
  return (
    actor.type === 'staff' ? toCustomerStaffDto(row, counts) : toCustomerCustomerDto(row)
  ) as CustomerDtoFor<A>;
}

const auditFields = (row: CustomerRow) => ({
  customerNo: row.customerNo,
  name: row.name,
  status: row.status,
  contactEmail: row.contactEmail,
  require2fa: row.require2fa,
  internalNote: row.internalNote,
});

const label = (row: Pick<CustomerRow, 'customerNo' | 'name'>) => `${row.customerNo} – ${row.name}`;

async function loadCustomer(actor: Actor, id: Id, includeDeleted = false): Promise<CustomerRow> {
  const row = await findCustomer(readDb(), visibilityFor(actor), id, { includeDeleted });
  if (!row) throw new NotFoundError('customer');
  return row;
}

/**
 * Beendet alle Sessions des Mandanten. Läuft nach dem Commit; ein Fehler macht die bereits
 * gespeicherte Änderung nicht rückgängig (die Session-Prüfung berücksichtigt den Kundenstatus
 * ohnehin bei jedem Request, B1) und wird protokolliert.
 */
async function revokeCustomerSessions(customerId: Id): Promise<void> {
  try {
    await sessionService.revokeAllForCustomer(customerId);
  } catch (error) {
    logger.error({ err: error, customerId }, 'Sessions des Kunden konnten nicht beendet werden');
  }
}

async function list<A extends Actor>(
  actor: A,
  query: CustomerListQuery,
): Promise<Page<CustomerDtoFor<A>>> {
  requirePermission(actor, 'customer.read');
  if (query.includeDeleted) requirePermission(actor, 'customer.delete');
  const rows = await listCustomers(readDb(), visibilityFor(actor), {
    q: query.q,
    status: query.status,
    includeDeleted: query.includeDeleted,
    limit: query.limit,
    after: decodeCursor(query.cursor, nameCursorSchema),
  });
  const pageRows = rows.slice(0, query.limit);
  const counts =
    actor.type === 'staff'
      ? await customerCounts(
          readDb(),
          pageRows.map((r) => r.id),
        )
      : undefined;
  return buildPage(
    rows,
    query.limit,
    (row) => dtoFor(actor, row, counts?.get(row.id)),
    (row) => ({ name: row.name, id: row.id }),
  );
}

async function listAll(actor: Actor): Promise<CustomerCustomerDto[]> {
  requirePermission(actor, 'customer.read');
  const rows = await listAllCustomers(readDb(), visibilityFor(actor));
  return rows.map(toCustomerCustomerDto);
}

async function get<A extends Actor>(actor: A, id: Id): Promise<CustomerDtoFor<A>> {
  requirePermission(actor, 'customer.read');
  const row = await loadCustomer(actor, id, actor.type === 'staff');
  requirePermission(actor, 'customer.read', { siteId: null, customerId: row.id });
  if (row.deletedAt) requirePermission(actor, 'customer.delete', { siteId: null });
  const counts =
    actor.type === 'staff' ? (await customerCounts(readDb(), [row.id])).get(row.id) : undefined;
  return dtoFor(actor, row, counts);
}

async function create(actor: Actor, input: CreateCustomerInput): Promise<CustomerStaffDto> {
  // Kunden sind standortlos: Anlegen nur mit globalem Scope (Koordinator-Entscheidung 5.1.2).
  requirePermission(actor, 'customer.write', { siteId: null });
  return withTx(async (tx) => {
    const id = await mapWriteErrors('customerNo', () =>
      insertCustomer(
        tx,
        {
          customerNo: input.customerNo,
          name: input.name,
          status: input.status,
          contactEmail: input.contactEmail ?? null,
          require2fa: input.require2fa,
          internalNote: input.internalNote ?? null,
        },
        actorId(actor),
      ),
    );
    const row = (await lockCustomer(tx, id))!;
    await audit.record(tx, actor, {
      action: 'customer.create',
      entityType: 'customer',
      entityId: id,
      entityLabel: label(row),
      customerId: id,
      diff: audit.snapshot('created', auditFields(row)),
    });
    return toCustomerStaffDto(row, { prefixCount: 0, addressCount: 0, userCount: 0 });
  });
}

async function update(actor: Actor, id: Id, input: UpdateCustomerInput): Promise<CustomerStaffDto> {
  requirePermission(actor, 'customer.write');
  const visible = await loadCustomer(actor, id);
  requirePermission(actor, 'customer.write', { siteId: null, customerId: visible.id });

  const { after, suspended } = await withTx(async (tx) => {
    const before = await lockCustomer(tx, id);
    if (!before || before.deletedAt) throw new NotFoundError('customer');

    const patch = {
      ...(input.customerNo !== undefined && { customerNo: input.customerNo }),
      ...(input.name !== undefined && { name: input.name }),
      ...(input.status !== undefined && { status: input.status }),
      ...(input.contactEmail !== undefined && { contactEmail: input.contactEmail }),
      ...(input.require2fa !== undefined && { require2fa: input.require2fa }),
      ...(input.internalNote !== undefined && { internalNote: input.internalNote }),
    };
    const diff = audit.diff(auditFields(before), patch);
    if (!diff) return { after: before, suspended: false };

    await mapWriteErrors('customerNo', () => updateCustomer(tx, id, patch, actorId(actor)));
    const changed = (await lockCustomer(tx, id))!;
    await audit.record(tx, actor, {
      action: 'customer.update',
      entityType: 'customer',
      entityId: id,
      entityLabel: label(changed),
      customerId: id,
      diff,
    });
    return {
      after: changed,
      suspended: before.status !== 'suspended' && changed.status === 'suspended',
    };
  });

  if (suspended) await revokeCustomerSessions(id);
  const counts = (await customerCounts(readDb(), [id])).get(id);
  return toCustomerStaffDto(after, counts);
}

async function remove(actor: Actor, id: Id): Promise<void> {
  requirePermission(actor, 'customer.delete');
  const visible = await loadCustomer(actor, id);
  requirePermission(actor, 'customer.delete', { siteId: null, customerId: visible.id });

  await withTx(async (tx) => {
    const row = await lockCustomer(tx, id);
    if (!row || row.deletedAt) throw new NotFoundError('customer');

    const deps = await customerDependencies(tx, id);
    if (deps.prefixes || deps.addresses) {
      throw new ConflictError('assigned_to_customer', {
        detail: 'Dem Kunden sind noch Netze oder Einzel-IPs zugewiesen.',
        details: { entity: 'customer', blockedBy: deps },
      });
    }
    await setCustomerDeleted(tx, id, true, actorId(actor));
    await audit.record(tx, actor, {
      action: 'customer.delete',
      entityType: 'customer',
      entityId: id,
      entityLabel: label(row),
      customerId: id,
      diff: audit.snapshot('snapshot', auditFields(row)),
    });
  });
  // Ein gelöschter Mandant hat keine gültigen Kundenlogins mehr.
  await revokeCustomerSessions(id);
}

async function restore(actor: Actor, id: Id): Promise<CustomerStaffDto> {
  requirePermission(actor, 'customer.delete');
  const visible = await loadCustomer(actor, id, true);
  requirePermission(actor, 'customer.delete', { siteId: null, customerId: visible.id });

  const row = await withTx(async (tx) => {
    const locked = await lockCustomer(tx, id);
    if (!locked) throw new NotFoundError('customer');
    if (!locked.deletedAt) {
      throw new ConflictError('conflict', { detail: 'Der Kunde ist nicht gelöscht.' });
    }
    if (await liveCustomerNoTaken(tx, locked.customerNo, id)) {
      throw new ConflictError('duplicate', { details: { field: 'customerNo' } });
    }
    await mapWriteErrors('customerNo', () => setCustomerDeleted(tx, id, false, actorId(actor)));
    const after = (await lockCustomer(tx, id))!;
    await audit.record(tx, actor, {
      action: 'customer.restore',
      entityType: 'customer',
      entityId: id,
      entityLabel: label(after),
      customerId: id,
      diff: audit.snapshot('snapshot', auditFields(after)),
    });
    return after;
  });
  const counts = (await customerCounts(readDb(), [id])).get(id);
  return toCustomerStaffDto(row, counts);
}

export const customerService: CustomerService = {
  list,
  listAll,
  get,
  create,
  update,
  remove,
  restore,
};
