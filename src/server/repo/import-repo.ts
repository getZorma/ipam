/**
 * Datenzugriff des CSV-Imports (AP-16): `import_jobs` sowie die lesenden Abfragen des
 * Probelaufs (Netz zur Adresse, vorhandene Adresse, Prefix-Überlappung, Standort-/VLAN-Auflösung).
 * Geschrieben wird hier nur in `import_jobs`; Adressen und Prefixe schreiben ausschließlich
 * die Services (Gateway-Schutz).
 */
import 'server-only';
import { and, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Visibility } from '../authz/visibility';
import type { ImportStatus, ImportType } from '../contracts/enums';
import type { DbOrTx, Tx } from '../db/client';
import { dhcpRanges, importJobs, ipAddresses, prefixes, sites, vlans } from '../db/schema';
import type { ImportJobRow } from './rows';
import { addressVisibility, prefixVisibility, siteVisibility } from './visibility-filters';

// --- import_jobs ------------------------------------------------------------------------

export interface NewImportJob {
  userId: number;
  type: ImportType;
  filename: string;
  options: Record<string, unknown>;
  stats: Record<string, unknown>;
  report: unknown[];
  payload: string;
  expiresAt: Date;
}

export async function insertImportJob(tx: Tx, job: NewImportJob): Promise<number> {
  const [row] = await tx
    .insert(importJobs)
    .values({ ...job, status: 'validated' })
    .$returningId();
  if (!row) throw new Error('import_jobs: keine ID erhalten');
  return row.id;
}

export async function findImportJob(db: DbOrTx, id: number): Promise<ImportJobRow | null> {
  const [row] = await db.select().from(importJobs).where(eq(importJobs.id, id)).limit(1);
  return row ?? null;
}

/**
 * Beansprucht einen Job für den Commit (genau ein Aufrufer gewinnt): nur `validated`, nicht
 * abgelaufen, noch nie übernommen. Danach ist `committed_at` gesetzt.
 */
export async function claimImportJob(tx: Tx, id: number, now: Date): Promise<boolean> {
  const [result] = await tx
    .update(importJobs)
    .set({ committedAt: now })
    .where(
      and(
        eq(importJobs.id, id),
        eq(importJobs.status, 'validated'),
        isNull(importJobs.committedAt),
        gt(importJobs.expiresAt, now),
      ),
    );
  return result.affectedRows === 1;
}

export async function updateImportJob(
  tx: Tx,
  id: number,
  patch: {
    status?: ImportStatus;
    stats?: Record<string, unknown>;
    report?: unknown[];
    /** `null` leert die Nutzdaten (nach dem Commit nicht mehr nötig). */
    payload?: string | null;
  },
): Promise<void> {
  await tx.update(importJobs).set(patch).where(eq(importJobs.id, id));
}

/** Nicht übernommene Jobs ablaufen lassen, Nutzdaten leeren; alte Jobs löschen. */
export async function expireImportJobs(
  db: DbOrTx,
  now: Date,
  deleteBefore: Date,
): Promise<{ expired: number; deleted: number }> {
  const [expired] = await db
    .update(importJobs)
    .set({ status: 'expired', payload: null })
    .where(and(eq(importJobs.status, 'validated'), lt(importJobs.expiresAt, now)));
  const [deleted] = await db
    .delete(importJobs)
    .where(
      and(
        inArray(importJobs.status, ['expired', 'committed', 'failed']),
        lt(importJobs.createdAt, deleteBefore),
      ),
    );
  return { expired: expired.affectedRows, deleted: deleted.affectedRows };
}

// --- Probelauf: Adressen ----------------------------------------------------------------

type Family = 4 | 6;

/** Sichtbares Netz (`kind = 'network'`) zu einer Prefix-ID. */
export async function findVisibleNetwork(db: DbOrTx, visibility: Visibility, id: number) {
  const [row] = await db
    .select()
    .from(prefixes)
    .where(
      and(
        eq(prefixes.id, id),
        eq(prefixes.kind, 'network'),
        isNull(prefixes.deletedAt),
        prefixVisibility(visibility),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Das (sichtbare) Netz, das die Adresse enthält. Netze überlappen nicht ⇒ höchstens eines. */
export async function findNetworkContaining(
  db: DbOrTx,
  visibility: Visibility,
  family: Family,
  address: Buffer,
) {
  const [row] = await db
    .select()
    .from(prefixes)
    .where(
      and(
        eq(prefixes.family, family),
        eq(prefixes.kind, 'network'),
        isNull(prefixes.deletedAt),
        sql`${prefixes.start} <= ${address}`,
        sql`${prefixes.end} >= ${address}`,
        prefixVisibility(visibility),
      ),
    )
    .orderBy(sql`${prefixes.prefixLen} DESC`)
    .limit(1);
  return row ?? null;
}

export interface ExistingAddress {
  id: number;
  status: string;
  version: number;
  staffLocked: boolean;
  customerId: number | null;
  prefixId: number;
  /** Für den Akteur sichtbar (sonst darf nichts über die Zeile verraten werden). */
  visible: boolean;
}

/**
 * Vorhandene Adresszeile (systemweit eindeutig). `visible` gibt an, ob der Akteur sie sehen darf;
 * Aufrufer melden bei `false` nur „belegt“ – keine Details fremder Mandanten.
 */
export async function findExistingAddress(
  db: DbOrTx,
  visibility: Visibility,
  family: Family,
  address: Buffer,
): Promise<ExistingAddress | null> {
  const [row] = await db
    .select({
      id: ipAddresses.id,
      status: ipAddresses.status,
      version: ipAddresses.version,
      staffLocked: ipAddresses.staffLocked,
      customerId: ipAddresses.customerId,
      prefixId: ipAddresses.prefixId,
    })
    .from(ipAddresses)
    .where(and(eq(ipAddresses.family, family), eq(ipAddresses.address, address)))
    .limit(1);
  if (!row) return null;
  const [visible] = await db
    .select({ id: ipAddresses.id })
    .from(ipAddresses)
    .innerJoin(prefixes, eq(prefixes.id, ipAddresses.prefixId))
    .where(and(eq(ipAddresses.id, row.id), addressVisibility(visibility)))
    .limit(1);
  return { ...row, visible: Boolean(visible) };
}

export async function listDhcpRanges(db: DbOrTx, networkId: number) {
  return db
    .select({ start: dhcpRanges.start, end: dhcpRanges.end })
    .from(dhcpRanges)
    .where(eq(dhcpRanges.prefixId, networkId));
}

// --- Probelauf: Prefixe -----------------------------------------------------------------

/** Standort zu einem Kürzel (sichtbare, nicht gelöschte). */
export async function findSiteByCode(db: DbOrTx, visibility: Visibility, code: string) {
  const [row] = await db
    .select({ id: sites.id })
    .from(sites)
    .where(and(eq(sites.code, code), isNull(sites.deletedAt), siteVisibility(visibility)))
    .limit(1);
  return row ?? null;
}

export async function findVlanByVid(db: DbOrTx, siteId: number, vid: number) {
  const [row] = await db
    .select({ id: vlans.id })
    .from(vlans)
    .where(and(eq(vlans.siteId, siteId), eq(vlans.vid, vid), isNull(vlans.deletedAt)))
    .limit(1);
  return row ?? null;
}

export interface OverlappingPrefix {
  kind: 'container' | 'network';
  start: Buffer;
  end: Buffer;
  prefixLen: number;
}

/** Bestehende (nicht gelöschte) Prefixe, die den Bereich schneiden – für die Konfliktmeldung. */
export async function findOverlappingPrefixes(
  db: DbOrTx,
  family: Family,
  start: Buffer,
  end: Buffer,
): Promise<OverlappingPrefix[]> {
  return db
    .select({
      kind: prefixes.kind,
      start: prefixes.start,
      end: prefixes.end,
      prefixLen: prefixes.prefixLen,
    })
    .from(prefixes)
    .where(
      and(
        eq(prefixes.family, family),
        isNull(prefixes.deletedAt),
        sql`${prefixes.start} <= ${end}`,
        sql`${prefixes.end} >= ${start}`,
      ),
    )
    .limit(64);
}
