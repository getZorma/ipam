/**
 * Lesende Abfragen für den CSV-Export (AP-16). Jede Funktion verlangt eine `Visibility` und
 * bindet den passenden Sichtbarkeitsfilter ein; gelesen wird in Blöcken (Keyset), damit der
 * Export gestreamt werden kann, ohne die Ergebnismenge im Speicher zu halten.
 *
 * Es werden bewusst nur Textspalten geliefert – Binärwerte verlassen den Repo-Layer nicht
 * (Ausnahme: der opake Cursor `ExportCursor`).
 */
import 'server-only';
import { type SQL, and, eq, gt, isNull, like, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import type { Visibility } from '../authz/visibility';
import type { DbOrTx } from '../db/client';
import { assignmentHistory, customers, ipAddresses, prefixes, sites } from '../db/schema';
import { addressVisibility, customerVisibility, prefixVisibility } from './visibility-filters';

export const EXPORT_BATCH_SIZE = 1000;

/** Bereich eines (sichtbaren) Prefix, der als Filter „innerhalb von …“ dient. */
export interface ExportRange {
  family: 4 | 6;
  start: Buffer;
  end: Buffer;
}

export interface ExportFilter {
  siteId?: number;
  customerId?: number;
  family?: 4 | 6;
  q?: string;
  within?: ExportRange;
}

/** Opaker Fortsetzungspunkt (letzte gelieferte Zeile). */
export type ExportCursor =
  { kind: 'ordered'; family: 4 | 6; value: Buffer; tie: number } | { kind: 'id'; id: number };

export interface ExportBatch<Row> {
  rows: Row[];
  /** `null` = keine weiteren Zeilen. */
  next: ExportCursor | null;
}

const isoOrNull = (value: Date | null) => (value ? value.toISOString() : null);

/** `%`, `_` und `\` in Suchtexten neutralisieren. */
export const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

function finish<Row>(rows: Row[], cursorOf: (row: Row) => ExportCursor): ExportBatch<Row> {
  const page = rows.slice(0, EXPORT_BATCH_SIZE);
  const last = page.at(-1);
  return { rows: page, next: rows.length > EXPORT_BATCH_SIZE && last ? cursorOf(last) : null };
}

// --- Prefixe ----------------------------------------------------------------------------

export interface PrefixExportRow {
  cidr: string;
  family: 4 | 6;
  kind: string;
  role: string;
  name: string | null;
  description: string | null;
  status: string;
  siteCode: string | null;
  siteName: string | null;
  customerNo: string | null;
  customerName: string | null;
  effectiveCustomerNo: string | null;
  internalNote: string | null;
  createdAt: string;
  updatedAt: string;
  /** Nur für den Cursor. */
  startValue: Buffer;
  prefixLen: number;
}

export async function exportPrefixes(
  db: DbOrTx,
  visibility: Visibility,
  filter: ExportFilter,
  after: ExportCursor | null,
): Promise<ExportBatch<PrefixExportRow>> {
  const direct = alias(customers, 'direct_customer');
  const effective = alias(customers, 'effective_customer');
  const where: (SQL | undefined)[] = [isNull(prefixes.deletedAt), prefixVisibility(visibility)];
  if (filter.siteId) where.push(eq(prefixes.siteId, filter.siteId));
  if (filter.family) where.push(eq(prefixes.family, filter.family));
  if (filter.customerId) where.push(eq(prefixes.effectiveCustomerId, filter.customerId));
  if (filter.within) {
    where.push(
      eq(prefixes.family, filter.within.family),
      sql`${prefixes.start} >= ${filter.within.start}`,
      sql`${prefixes.end} <= ${filter.within.end}`,
    );
  }
  if (filter.q) {
    const text = escapeLike(filter.q);
    where.push(
      or(
        like(prefixes.cidr, `${text}%`),
        like(prefixes.name, `%${text}%`),
        like(prefixes.description, `%${text}%`),
      ),
    );
  }
  if (after?.kind === 'ordered') {
    where.push(
      or(
        gt(prefixes.family, after.family),
        and(eq(prefixes.family, after.family), gt(prefixes.start, after.value)),
        and(
          eq(prefixes.family, after.family),
          eq(prefixes.start, after.value),
          gt(prefixes.prefixLen, after.tie),
        ),
      ),
    );
  }
  const rows = await db
    .select({
      cidr: prefixes.cidr,
      family: prefixes.family,
      kind: prefixes.kind,
      role: prefixes.role,
      name: prefixes.name,
      description: prefixes.description,
      status: prefixes.status,
      siteCode: sites.code,
      siteName: sites.name,
      customerNo: direct.customerNo,
      customerName: direct.name,
      effectiveCustomerNo: effective.customerNo,
      internalNote: prefixes.internalNote,
      createdAt: prefixes.createdAt,
      updatedAt: prefixes.updatedAt,
      startValue: prefixes.start,
      prefixLen: prefixes.prefixLen,
    })
    .from(prefixes)
    .leftJoin(sites, eq(sites.id, prefixes.siteId))
    .leftJoin(direct, eq(direct.id, prefixes.customerId))
    .leftJoin(effective, eq(effective.id, prefixes.effectiveCustomerId))
    .where(and(...where))
    .orderBy(prefixes.family, prefixes.start, prefixes.prefixLen)
    .limit(EXPORT_BATCH_SIZE + 1);
  return finish(
    rows.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    })),
    (r): ExportCursor => ({
      kind: 'ordered',
      family: r.family,
      value: r.startValue,
      tie: r.prefixLen,
    }),
  );
}

// --- Adressen ---------------------------------------------------------------------------

export interface AddressExportRow {
  address: string;
  family: 4 | 6;
  networkCidr: string;
  status: string;
  hostname: string | null;
  description: string | null;
  mac: string | null;
  customerNo: string | null;
  customerName: string | null;
  staffLocked: boolean;
  internalNote: string | null;
  siteCode: string | null;
  updatedAt: string;
  addressValue: Buffer;
}

export async function exportAddresses(
  db: DbOrTx,
  visibility: Visibility,
  filter: ExportFilter,
  after: ExportCursor | null,
): Promise<ExportBatch<AddressExportRow>> {
  const where: (SQL | undefined)[] = [isNull(prefixes.deletedAt), addressVisibility(visibility)];
  if (filter.siteId) where.push(eq(prefixes.siteId, filter.siteId));
  if (filter.family) where.push(eq(ipAddresses.family, filter.family));
  if (filter.customerId) {
    where.push(
      or(
        eq(ipAddresses.customerId, filter.customerId),
        eq(prefixes.effectiveCustomerId, filter.customerId),
      ),
    );
  }
  if (filter.within) {
    where.push(
      eq(ipAddresses.family, filter.within.family),
      sql`${ipAddresses.address} >= ${filter.within.start}`,
      sql`${ipAddresses.address} <= ${filter.within.end}`,
    );
  }
  if (filter.q) {
    const text = escapeLike(filter.q);
    where.push(
      or(
        like(ipAddresses.addressText, `${text}%`),
        like(ipAddresses.hostname, `${text}%`),
        like(ipAddresses.mac, `${text}%`),
        like(ipAddresses.description, `%${text}%`),
      ),
    );
  }
  if (after?.kind === 'ordered') {
    where.push(
      or(
        gt(ipAddresses.family, after.family),
        and(eq(ipAddresses.family, after.family), gt(ipAddresses.address, after.value)),
      ),
    );
  }
  const rows = await db
    .select({
      address: ipAddresses.addressText,
      family: ipAddresses.family,
      networkCidr: prefixes.cidr,
      status: ipAddresses.status,
      hostname: ipAddresses.hostname,
      description: ipAddresses.description,
      mac: ipAddresses.mac,
      customerNo: customers.customerNo,
      customerName: customers.name,
      staffLocked: ipAddresses.staffLocked,
      internalNote: ipAddresses.internalNote,
      siteCode: sites.code,
      updatedAt: ipAddresses.updatedAt,
      addressValue: ipAddresses.address,
    })
    .from(ipAddresses)
    .innerJoin(prefixes, eq(prefixes.id, ipAddresses.prefixId))
    .leftJoin(sites, eq(sites.id, prefixes.siteId))
    .leftJoin(customers, eq(customers.id, ipAddresses.customerId))
    .where(and(...where))
    .orderBy(ipAddresses.family, ipAddresses.address)
    .limit(EXPORT_BATCH_SIZE + 1);
  return finish(
    rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() })),
    (r): ExportCursor => ({ kind: 'ordered', family: r.family, value: r.addressValue, tie: 0 }),
  );
}

// --- Kunden (nur Betreiber) -------------------------------------------------------------

export interface CustomerExportRow {
  id: number;
  customerNo: string;
  name: string;
  status: string;
  contactEmail: string | null;
  require2fa: boolean;
  internalNote: string | null;
  createdAt: string;
}

export async function exportCustomers(
  db: DbOrTx,
  visibility: Visibility,
  filter: ExportFilter,
  after: ExportCursor | null,
): Promise<ExportBatch<CustomerExportRow>> {
  const where: (SQL | undefined)[] = [isNull(customers.deletedAt), customerVisibility(visibility)];
  if (filter.customerId) where.push(eq(customers.id, filter.customerId));
  if (filter.q) {
    const text = escapeLike(filter.q);
    where.push(or(like(customers.customerNo, `${text}%`), like(customers.name, `%${text}%`)));
  }
  if (after?.kind === 'id') where.push(gt(customers.id, after.id));
  const rows = await db
    .select({
      id: customers.id,
      customerNo: customers.customerNo,
      name: customers.name,
      status: customers.status,
      contactEmail: customers.contactEmail,
      require2fa: customers.require2fa,
      internalNote: customers.internalNote,
      createdAt: customers.createdAt,
    })
    .from(customers)
    .where(and(...where))
    .orderBy(customers.id)
    .limit(EXPORT_BATCH_SIZE + 1);
  return finish(
    rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    (r): ExportCursor => ({ kind: 'id', id: r.id }),
  );
}

// --- Zuweisungshistorie -----------------------------------------------------------------

export interface AssignmentExportRow {
  id: number;
  customerNo: string;
  customerName: string;
  targetType: string;
  range: string;
  assignedAt: string;
  releasedAt: string | null;
  note: string | null;
}

/**
 * Sichtbarkeit der Historie: Kunden sehen nur eigene Zeilen; Betreiber mit Standort-Scope nur
 * Zuweisungen, deren Prefix bzw. Adresse (noch) in einem sichtbaren Netz liegt.
 */
function assignmentVisibility(visibility: Visibility): SQL | undefined {
  switch (visibility.kind) {
    case 'all':
      return undefined;
    case 'none':
      return sql`FALSE`;
    case 'customers':
      return sql`${assignmentHistory.customerId} IN (${sql.join(
        visibility.customerIds.map((id) => sql`${id}`),
        sql`, `,
      )})`;
    case 'sites': {
      const ids = sql.join(
        visibility.siteIds.map((id) => sql`${id}`),
        sql`, `,
      );
      return sql`(
        ${assignmentHistory.prefixId} IN (SELECT p.id FROM prefixes p WHERE p.site_id IN (${ids}) OR p.site_id IS NULL)
        OR ${assignmentHistory.ipAddressId} IN (
          SELECT a.id FROM ip_addresses a JOIN prefixes p ON p.id = a.prefix_id
          WHERE p.site_id IN (${ids}) OR p.site_id IS NULL)
      )`;
    }
  }
}

export async function exportAssignments(
  db: DbOrTx,
  visibility: Visibility,
  filter: ExportFilter,
  after: ExportCursor | null,
): Promise<ExportBatch<AssignmentExportRow>> {
  const where: (SQL | undefined)[] = [assignmentVisibility(visibility)];
  if (filter.customerId) where.push(eq(assignmentHistory.customerId, filter.customerId));
  if (filter.family) where.push(eq(assignmentHistory.family, filter.family));
  if (filter.within) {
    where.push(
      eq(assignmentHistory.family, filter.within.family),
      sql`${assignmentHistory.start} >= ${filter.within.start}`,
      sql`${assignmentHistory.end} <= ${filter.within.end}`,
    );
  }
  if (filter.q) where.push(like(assignmentHistory.rangeText, `${escapeLike(filter.q)}%`));
  if (after?.kind === 'id') where.push(gt(assignmentHistory.id, after.id));
  const rows = await db
    .select({
      id: assignmentHistory.id,
      customerNo: customers.customerNo,
      customerName: customers.name,
      targetType: assignmentHistory.targetType,
      range: assignmentHistory.rangeText,
      assignedAt: assignmentHistory.assignedAt,
      releasedAt: assignmentHistory.releasedAt,
      note: assignmentHistory.note,
    })
    .from(assignmentHistory)
    .innerJoin(customers, eq(customers.id, assignmentHistory.customerId))
    .where(and(...where))
    .orderBy(assignmentHistory.id)
    .limit(EXPORT_BATCH_SIZE + 1);
  return finish(
    rows.map((r) => ({
      ...r,
      assignedAt: r.assignedAt.toISOString(),
      releasedAt: isoOrNull(r.releasedAt),
    })),
    (r): ExportCursor => ({ kind: 'id', id: r.id }),
  );
}
