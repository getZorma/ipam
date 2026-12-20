/** Repo Kunden (AP-04). */
import 'server-only';
import { type SQL, and, asc, count, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import type { Visibility } from '../authz/visibility';
import type { DbOrTx, Tx } from '../db/client';
import { customers, ipAddresses, prefixes, users } from '../db/schema';
import type { CustomerStatus } from '../contracts/enums';
import type { CustomerRow } from './rows';
import { likeEscape } from './site-repo';
import { customerVisibility } from './visibility-filters';

export interface CustomerListFilter {
  q?: string;
  status?: CustomerStatus;
  includeDeleted?: boolean;
  limit: number;
  after?: { name: string; id: number } | null;
}

/** Eine Seite Kunden (Keyset nach `name`, `id`); liest `limit + 1` Zeilen. */
export async function listCustomers(
  db: DbOrTx,
  visibility: Visibility,
  filter: CustomerListFilter,
): Promise<CustomerRow[]> {
  const conditions: (SQL | undefined)[] = [customerVisibility(visibility)];
  if (!filter.includeDeleted) conditions.push(isNull(customers.deletedAt));
  if (filter.status) conditions.push(eq(customers.status, filter.status));
  if (filter.q) {
    const escaped = likeEscape(filter.q);
    conditions.push(
      or(like(customers.customerNo, `${escaped}%`), like(customers.name, `%${escaped}%`)),
    );
  }
  if (filter.after) {
    conditions.push(
      or(
        sql`${customers.name} > ${filter.after.name}`,
        and(eq(customers.name, filter.after.name), sql`${customers.id} > ${filter.after.id}`),
      ),
    );
  }
  return db
    .select()
    .from(customers)
    .where(and(...conditions))
    .orderBy(asc(customers.name), asc(customers.id))
    .limit(filter.limit + 1);
}

/** Alle sichtbaren, aktiven Kunden (Auswahllisten). */
export async function listAllCustomers(db: DbOrTx, visibility: Visibility): Promise<CustomerRow[]> {
  return db
    .select()
    .from(customers)
    .where(and(customerVisibility(visibility), isNull(customers.deletedAt)))
    .orderBy(asc(customers.name), asc(customers.id));
}

export interface CustomerCounts {
  prefixCount: number;
  addressCount: number;
  userCount: number;
}

/** Kennzahlen je Kunde (direkt zugewiesene Netze, Einzel-IPs, aktive Benutzer). */
export async function customerCounts(
  db: DbOrTx,
  ids: readonly number[],
): Promise<Map<number, CustomerCounts>> {
  const result = new Map<number, CustomerCounts>(
    ids.map((id) => [id, { prefixCount: 0, addressCount: 0, userCount: 0 }]),
  );
  if (ids.length === 0) return result;
  const list = [...ids];

  const p = await db
    .select({ id: prefixes.customerId, n: count() })
    .from(prefixes)
    .where(and(inArray(prefixes.customerId, list), isNull(prefixes.deletedAt)))
    .groupBy(prefixes.customerId);
  for (const row of p) if (row.id != null) result.get(row.id)!.prefixCount = row.n;

  const a = await db
    .select({ id: ipAddresses.customerId, n: count() })
    .from(ipAddresses)
    .where(inArray(ipAddresses.customerId, list))
    .groupBy(ipAddresses.customerId);
  for (const row of a) if (row.id != null) result.get(row.id)!.addressCount = row.n;

  const u = await db
    .select({ id: users.customerId, n: count() })
    .from(users)
    .where(and(inArray(users.customerId, list), isNull(users.deletedAt)))
    .groupBy(users.customerId);
  for (const row of u) if (row.id != null) result.get(row.id)!.userCount = row.n;

  return result;
}

export interface NewCustomer {
  customerNo: string;
  name: string;
  status: CustomerStatus;
  contactEmail?: string | null;
  require2fa: boolean;
  internalNote?: string | null;
}

export async function insertCustomer(
  tx: Tx,
  row: NewCustomer,
  actorId: number | null,
): Promise<number> {
  const [result] = await tx
    .insert(customers)
    .values({ ...row, createdBy: actorId, updatedBy: actorId })
    .$returningId();
  return result!.id;
}

export async function updateCustomer(
  tx: Tx,
  id: number,
  patch: Partial<NewCustomer>,
  actorId: number | null,
): Promise<void> {
  await tx
    .update(customers)
    .set({ ...patch, updatedBy: actorId })
    .where(eq(customers.id, id));
}

export async function setCustomerDeleted(
  tx: Tx,
  id: number,
  deleted: boolean,
  actorId: number | null,
): Promise<void> {
  await tx
    .update(customers)
    .set(
      deleted
        ? { deletedAt: new Date(), deletedBy: actorId, updatedBy: actorId }
        : { deletedAt: null, deletedBy: null, updatedBy: actorId },
    )
    .where(eq(customers.id, id));
}

export async function lockCustomer(tx: Tx, id: number): Promise<CustomerRow | null> {
  const [row] = await tx.select().from(customers).where(eq(customers.id, id)).for('update');
  return row ?? null;
}

export async function liveCustomerNoTaken(
  tx: Tx,
  customerNo: string,
  exceptId: number,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(
      and(
        eq(customers.customerNo, customerNo),
        eq(customers.live, 1),
        sql`${customers.id} <> ${exceptId}`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

export interface CustomerDependencies {
  prefixes: number;
  addresses: number;
}

/** Zuweisungen, die das Löschen eines Kunden verhindern (direkt oder geerbt zugewiesene Netze, Einzel-IPs). */
export async function customerDependencies(
  db: DbOrTx,
  customerId: number,
): Promise<CustomerDependencies> {
  const [p] = await db
    .select({ n: count() })
    .from(prefixes)
    .where(
      and(
        isNull(prefixes.deletedAt),
        or(eq(prefixes.customerId, customerId), eq(prefixes.effectiveCustomerId, customerId)),
      ),
    );
  const [a] = await db
    .select({ n: count() })
    .from(ipAddresses)
    .where(eq(ipAddresses.customerId, customerId));
  return { prefixes: p?.n ?? 0, addresses: a?.n ?? 0 };
}
