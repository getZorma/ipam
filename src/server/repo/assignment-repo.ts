/**
 * Kundenzuweisungen (AP-10): `prefixes.customer_id`/`effective_customer_id`,
 * `ip_addresses.customer_id` und `assignment_history`.
 *
 * Schreibende Funktionen verlangen eine `Tx` und setzen voraus, dass der Service vorher die
 * Sperren genommen hat (Adressraum → Netzzeile → Adresse, A §1.4). Lesende Funktionen
 * verlangen eine `Visibility`, sofern sie Objekte liefern, die nicht schon geprüft sind.
 */
import 'server-only';
import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import type { Visibility } from '../authz/visibility';
import type { IpFamily } from '../contracts/enums';
import type { DbOrTx, Tx } from '../db/client';
import {
  assignmentHistory,
  customers,
  ipAddresses,
  networkGateways,
  prefixes,
  sites,
  users,
} from '../db/schema';
import type { AddressRow, AssignmentHistoryRow, PrefixRow } from './rows';
import { addressVisibility, prefixVisibility } from './visibility-filters';

const directCustomer = alias(customers, 'direct_customer');
const effectiveCustomer = alias(customers, 'effective_customer');

// --- Ansichten für DTOs -----------------------------------------------------------------

export interface PrefixView {
  prefix: PrefixRow;
  site: { id: number; code: string; name: string } | null;
  customerName: string | null;
  effectiveCustomerName: string | null;
}

/** Prefix (auch gelöscht) samt Standort und Kundennamen, gefiltert nach Sichtbarkeit. */
export async function findPrefixView(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
): Promise<PrefixView | null> {
  const [row] = await db
    .select({
      prefix: prefixes,
      siteId: sites.id,
      siteCode: sites.code,
      siteName: sites.name,
      customerName: directCustomer.name,
      effectiveCustomerName: effectiveCustomer.name,
    })
    .from(prefixes)
    .leftJoin(sites, eq(sites.id, prefixes.siteId))
    .leftJoin(directCustomer, eq(directCustomer.id, prefixes.customerId))
    .leftJoin(effectiveCustomer, eq(effectiveCustomer.id, prefixes.effectiveCustomerId))
    .where(and(eq(prefixes.id, id), prefixVisibility(visibility)))
    .limit(1);
  if (!row) return null;
  return {
    prefix: row.prefix,
    site:
      row.siteId !== null && row.siteCode !== null && row.siteName !== null
        ? { id: row.siteId, code: row.siteCode, name: row.siteName }
        : null,
    customerName: row.customerName,
    effectiveCustomerName: row.effectiveCustomerName,
  };
}

export interface AddressView {
  address: AddressRow;
  network: Pick<PrefixRow, 'id' | 'cidr' | 'siteId' | 'effectiveCustomerId' | 'family'>;
  customerName: string | null;
  gatewayRole: (typeof networkGateways.$inferSelect)['role'] | null;
}

/** Adresse samt Netz, Kundenname und Gateway-Rolle, gefiltert nach Sichtbarkeit. */
export async function findAddressView(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
): Promise<AddressView | null> {
  const [row] = await db
    .select({
      address: ipAddresses,
      networkId: prefixes.id,
      networkCidr: prefixes.cidr,
      networkSiteId: prefixes.siteId,
      networkEffectiveCustomerId: prefixes.effectiveCustomerId,
      networkFamily: prefixes.family,
      customerName: directCustomer.name,
      gatewayRole: networkGateways.role,
    })
    .from(ipAddresses)
    .innerJoin(prefixes, eq(prefixes.id, ipAddresses.prefixId))
    .leftJoin(directCustomer, eq(directCustomer.id, ipAddresses.customerId))
    .leftJoin(networkGateways, eq(networkGateways.ipAddressId, ipAddresses.id))
    .where(and(eq(ipAddresses.id, id), addressVisibility(visibility)))
    .limit(1);
  if (!row) return null;
  return {
    address: row.address,
    network: {
      id: row.networkId,
      cidr: row.networkCidr,
      siteId: row.networkSiteId,
      effectiveCustomerId: row.networkEffectiveCustomerId,
      family: row.networkFamily,
    },
    customerName: row.customerName,
    gatewayRole: row.gatewayRole,
  };
}

// --- Teilbaum ---------------------------------------------------------------------------

type Range = Pick<PrefixRow, 'family' | 'start' | 'end' | 'prefixLen'>;

/** Bedingung „Prefix liegt im Block `range` (inkl. ihm selbst)“ – Bereichsscan auf (family, ip_start). */
function inSubtree(range: Range, options: { includeSelf: boolean }): SQL {
  return and(
    eq(prefixes.family, range.family),
    gte(prefixes.start, range.start),
    lte(prefixes.start, range.end),
    options.includeSelf
      ? gte(prefixes.prefixLen, range.prefixLen)
      : gt(prefixes.prefixLen, range.prefixLen),
  )!;
}

export interface AssignmentConflict {
  type: 'prefix' | 'address';
  id: number;
  label: string;
  customerId: number;
}

/**
 * Zuweisungen an ANDERE Kunden im Teilbaum (Prefixe und Einzel-IPs) – Grund für
 * `nested_assignment`. Nur aktive Prefixe; höchstens `limit` Treffer je Art.
 */
export async function findForeignAssignmentsInSubtree(
  tx: Tx,
  range: Range,
  customerId: number,
  limit = 20,
): Promise<AssignmentConflict[]> {
  const nested = await tx
    .select({ id: prefixes.id, label: prefixes.cidr, customerId: prefixes.customerId })
    .from(prefixes)
    .where(
      and(
        inSubtree(range, { includeSelf: false }),
        isNull(prefixes.deletedAt),
        isNotNull(prefixes.customerId),
        ne(prefixes.customerId, customerId),
      ),
    )
    .orderBy(asc(prefixes.start), asc(prefixes.prefixLen))
    .limit(limit);
  const addresses = await tx
    .select({
      id: ipAddresses.id,
      label: ipAddresses.addressText,
      customerId: ipAddresses.customerId,
    })
    .from(ipAddresses)
    .where(
      and(
        eq(ipAddresses.family, range.family),
        gte(ipAddresses.address, range.start),
        lte(ipAddresses.address, range.end),
        isNotNull(ipAddresses.customerId),
        ne(ipAddresses.customerId, customerId),
      ),
    )
    .orderBy(asc(ipAddresses.address))
    .limit(limit);
  return [
    ...nested.map((r) => ({
      type: 'prefix' as const,
      id: r.id,
      label: r.label,
      customerId: r.customerId!,
    })),
    ...addresses.map((r) => ({
      type: 'address' as const,
      id: r.id,
      label: r.label,
      customerId: r.customerId!,
    })),
  ];
}

/** Direkte Zuweisung eines Prefix setzen/entfernen (mit Versionserhöhung). */
export async function setPrefixCustomer(
  tx: Tx,
  prefixId: number,
  customerId: number | null,
  updatedBy: number | null,
): Promise<void> {
  await tx
    .update(prefixes)
    .set({ customerId, version: sql`${prefixes.version} + 1`, updatedBy })
    .where(eq(prefixes.id, prefixId));
}

/**
 * Bereichs-Update: `effective_customer_id` für den gesamten Teilbaum (inkl. des Prefix selbst
 * und gelöschter Zeilen, damit ein späteres Wiederherstellen konsistent ist).
 */
export async function setSubtreeEffectiveCustomer(
  tx: Tx,
  range: Range,
  customerId: number | null,
): Promise<number> {
  const [result] = await tx
    .update(prefixes)
    .set({ effectiveCustomerId: customerId })
    .where(inSubtree(range, { includeSelf: true }));
  return result.affectedRows;
}

/** Direkt zugewiesene Nachfahren (ohne den Prefix selbst), äußere zuerst. */
export async function listAssignedDescendants(tx: Tx, range: Range): Promise<PrefixRow[]> {
  return tx
    .select()
    .from(prefixes)
    .where(and(inSubtree(range, { includeSelf: false }), isNotNull(prefixes.customerId)))
    .orderBy(asc(prefixes.prefixLen), asc(prefixes.start));
}

/** Elternprefix (ungefiltert, nur in Tx – nach der Adressraum-Sperre). */
export async function findParentPrefix(tx: Tx, parentId: number | null): Promise<PrefixRow | null> {
  if (parentId === null) return null;
  const [row] = await tx.select().from(prefixes).where(eq(prefixes.id, parentId)).limit(1);
  return row ?? null;
}

// --- Einzel-IP --------------------------------------------------------------------------

export async function setAddressCustomer(
  tx: Tx,
  addressId: number,
  customerId: number | null,
  updatedBy: number | null,
): Promise<void> {
  await tx
    .update(ipAddresses)
    .set({ customerId, version: sql`${ipAddresses.version} + 1`, updatedBy })
    .where(eq(ipAddresses.id, addressId));
}

// --- assignment_history -----------------------------------------------------------------

export type NewAssignmentHistoryRow = typeof assignmentHistory.$inferInsert;

export async function insertAssignmentHistory(
  tx: Tx,
  row: NewAssignmentHistoryRow,
): Promise<number> {
  const [inserted] = await tx.insert(assignmentHistory).values(row).$returningId();
  return inserted!.id;
}

/**
 * Beendet laufende Historieneinträge eines Objekts (`released_at IS NULL`). Eine Notiz beim
 * Entziehen wird an die Notiz der Zuweisung angehängt.
 *
 * Auch für AP-09: `addressService.release()` beendet damit die Einzel-IP-Zuweisung, bevor die
 * Adresszeile gelöscht wird.
 */
export async function closeAssignmentHistory(
  tx: Tx,
  target: { type: 'prefix'; prefixId: number } | { type: 'address'; addressId: number },
  release: { at: Date; by: number | null; note?: string | null },
): Promise<number> {
  const open = await tx
    .select({ id: assignmentHistory.id, note: assignmentHistory.note })
    .from(assignmentHistory)
    .where(
      and(
        eq(assignmentHistory.targetType, target.type),
        target.type === 'prefix'
          ? eq(assignmentHistory.prefixId, target.prefixId)
          : eq(assignmentHistory.ipAddressId, target.addressId),
        isNull(assignmentHistory.releasedAt),
      ),
    )
    .for('update');
  for (const row of open) {
    const note = release.note
      ? (row.note ? `${row.note} | ${release.note}` : release.note).slice(0, 500)
      : row.note;
    await tx
      .update(assignmentHistory)
      .set({ releasedAt: release.at, releasedBy: release.by, note })
      .where(eq(assignmentHistory.id, row.id));
  }
  return open.length;
}

const assignedUser = alias(users, 'assigned_user');
const releasedUser = alias(users, 'released_user');

export interface AssignmentListRow extends AssignmentHistoryRow {
  customerName: string;
  assignedByName: string | null;
  releasedByName: string | null;
  /** Das Objekt existiert noch (Prefix nicht gelöscht bzw. Adresszeile vorhanden). */
  targetExists: boolean;
}

function historySelect(db: DbOrTx) {
  return db
    .select({
      row: assignmentHistory,
      customerName: customers.name,
      assignedByName: assignedUser.displayName,
      releasedByName: releasedUser.displayName,
      livePrefixId: prefixes.id,
      liveAddressId: ipAddresses.id,
    })
    .from(assignmentHistory)
    .innerJoin(customers, eq(customers.id, assignmentHistory.customerId))
    .leftJoin(assignedUser, eq(assignedUser.id, assignmentHistory.assignedBy))
    .leftJoin(releasedUser, eq(releasedUser.id, assignmentHistory.releasedBy))
    .leftJoin(
      prefixes,
      and(eq(prefixes.id, assignmentHistory.prefixId), isNull(prefixes.deletedAt)),
    )
    .leftJoin(ipAddresses, eq(ipAddresses.id, assignmentHistory.ipAddressId));
}

type HistorySelectRow = Awaited<ReturnType<ReturnType<typeof historySelect>['where']>>[number];

function toListRow(row: HistorySelectRow): AssignmentListRow {
  return {
    ...row.row,
    customerName: row.customerName,
    assignedByName: row.assignedByName,
    releasedByName: row.releasedByName,
    targetExists:
      row.row.targetType === 'prefix' ? row.livePrefixId !== null : row.liveAddressId !== null,
  };
}

export interface AssignmentCursor {
  assignedAt: Date;
  id: number;
}

/**
 * Zuweisungen eines Kunden, neueste zuerst (Keyset über `assigned_at, id`).
 * Der Service hat den Kunden vorher mit `Visibility` geladen. Liest `limit + 1` Zeilen.
 */
export async function listCustomerAssignments(
  db: DbOrTx,
  customerId: number,
  filter: { targetType?: 'prefix' | 'address'; active?: boolean },
  page: { after: AssignmentCursor | null; limit: number },
): Promise<AssignmentListRow[]> {
  const rows = await historySelect(db)
    .where(
      and(
        eq(assignmentHistory.customerId, customerId),
        filter.targetType ? eq(assignmentHistory.targetType, filter.targetType) : undefined,
        filter.active === undefined
          ? undefined
          : filter.active
            ? isNull(assignmentHistory.releasedAt)
            : isNotNull(assignmentHistory.releasedAt),
        page.after
          ? or(
              lt(assignmentHistory.assignedAt, page.after.assignedAt),
              and(
                eq(assignmentHistory.assignedAt, page.after.assignedAt),
                lt(assignmentHistory.id, page.after.id),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(desc(assignmentHistory.assignedAt), desc(assignmentHistory.id))
    .limit(page.limit + 1);
  return rows.map(toListRow);
}

/**
 * Zuweisungen, die die Adresse `ip` enthalten – per Punktabfragen über die Kandidaten-Starts
 * (`containingPrefixes`, A §1.3) statt Bereichsscan. Optional nur die zum Zeitpunkt `at`
 * laufenden. Neueste zuerst.
 */
export async function findAssignmentsContaining(
  db: DbOrTx,
  family: IpFamily,
  ip: Buffer,
  candidateStarts: readonly Buffer[],
  at?: Date,
): Promise<AssignmentListRow[]> {
  const rows = await historySelect(db)
    .where(
      and(
        eq(assignmentHistory.family, family),
        inArray(assignmentHistory.start, [...candidateStarts]),
        gte(assignmentHistory.end, ip),
        at ? lte(assignmentHistory.assignedAt, at) : undefined,
        at
          ? or(isNull(assignmentHistory.releasedAt), gt(assignmentHistory.releasedAt, at))
          : undefined,
      ),
    )
    .orderBy(desc(assignmentHistory.assignedAt), desc(assignmentHistory.id))
    .limit(500);
  return rows.map(toListRow);
}

/**
 * Standorte der aktiven Prefixe, die `ip` enthalten (Punktabfragen) – für die Einschränkung
 * der Historienabfrage bei Standort-Scope.
 */
export async function findContainingPrefixSiteIds(
  db: DbOrTx,
  family: IpFamily,
  ip: Buffer,
  candidateStarts: readonly Buffer[],
): Promise<(number | null)[]> {
  const rows = await db
    .select({ siteId: prefixes.siteId })
    .from(prefixes)
    .where(
      and(
        eq(prefixes.family, family),
        inArray(prefixes.start, [...candidateStarts]),
        gte(prefixes.end, ip),
        isNull(prefixes.deletedAt),
      ),
    );
  return rows.map((r) => r.siteId);
}
