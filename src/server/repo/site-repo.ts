/** Repo Standorte (AP-04). Lesende Funktionen verlangen `Visibility`; Schreiben nur in `withTx()`. */
import 'server-only';
import { type SQL, and, asc, count, eq, isNull, like, or, sql } from 'drizzle-orm';
import type { Visibility } from '../authz/visibility';
import type { DbOrTx, Tx } from '../db/client';
import { prefixes, sites, vlans, vpnTunnels } from '../db/schema';
import type { SiteRow } from './rows';
import { siteVisibility } from './visibility-filters';

export interface SiteListFilter {
  q?: string;
  includeDeleted?: boolean;
  limit: number;
  after?: { code: string; id: number } | null;
}

/** Escape für LIKE-Muster (`%`, `_`, `\`). */
export const likeEscape = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Eine Seite Standorte (Keyset nach `code`, `id`); liest `limit + 1` Zeilen. */
export async function listSites(
  db: DbOrTx,
  visibility: Visibility,
  filter: SiteListFilter,
): Promise<SiteRow[]> {
  const conditions: (SQL | undefined)[] = [siteVisibility(visibility)];
  if (!filter.includeDeleted) conditions.push(isNull(sites.deletedAt));
  if (filter.q) {
    const pattern = `%${likeEscape(filter.q)}%`;
    conditions.push(
      or(like(sites.code, pattern), like(sites.name, pattern), like(sites.city, pattern)),
    );
  }
  if (filter.after) {
    conditions.push(
      or(
        sql`${sites.code} > ${filter.after.code}`,
        and(eq(sites.code, filter.after.code), sql`${sites.id} > ${filter.after.id}`),
      ),
    );
  }
  return db
    .select()
    .from(sites)
    .where(and(...conditions))
    .orderBy(asc(sites.code), asc(sites.id))
    .limit(filter.limit + 1);
}

/** Alle sichtbaren, aktiven Standorte (Auswahllisten). */
export async function listAllSites(db: DbOrTx, visibility: Visibility): Promise<SiteRow[]> {
  return db
    .select()
    .from(sites)
    .where(and(siteVisibility(visibility), isNull(sites.deletedAt)))
    .orderBy(asc(sites.code), asc(sites.id));
}

export type NewSite = Pick<
  typeof sites.$inferInsert,
  'code' | 'name' | 'street' | 'zip' | 'city' | 'country' | 'description'
>;

export async function insertSite(tx: Tx, row: NewSite, actorId: number | null): Promise<number> {
  const [result] = await tx
    .insert(sites)
    .values({ ...row, createdBy: actorId, updatedBy: actorId })
    .$returningId();
  return result!.id;
}

export async function updateSite(
  tx: Tx,
  id: number,
  patch: Partial<NewSite>,
  actorId: number | null,
): Promise<void> {
  await tx
    .update(sites)
    .set({ ...patch, updatedBy: actorId })
    .where(eq(sites.id, id));
}

export async function setSiteDeleted(
  tx: Tx,
  id: number,
  deleted: boolean,
  actorId: number | null,
): Promise<void> {
  await tx
    .update(sites)
    .set(
      deleted
        ? { deletedAt: new Date(), deletedBy: actorId, updatedBy: actorId }
        : { deletedAt: null, deletedBy: null, updatedBy: actorId },
    )
    .where(eq(sites.id, id));
}

/** Zeile sperren (`FOR UPDATE`), auch gelöschte. */
export async function lockSite(tx: Tx, id: number): Promise<SiteRow | null> {
  const [row] = await tx.select().from(sites).where(eq(sites.id, id)).for('update');
  return row ?? null;
}

/** Existiert ein aktiver Standort mit diesem Code? (Konfliktprüfung beim Wiederherstellen.) */
export async function liveSiteCodeTaken(tx: Tx, code: string, exceptId: number): Promise<boolean> {
  const [row] = await tx
    .select({ id: sites.id })
    .from(sites)
    .where(and(eq(sites.code, code), eq(sites.live, 1), sql`${sites.id} <> ${exceptId}`))
    .limit(1);
  return Boolean(row);
}

export interface SiteDependencies {
  prefixes: number;
  vlans: number;
  tunnels: number;
}

/** Abhängigkeiten, die das Löschen eines Standorts verhindern. */
export async function siteDependencies(db: DbOrTx, siteId: number): Promise<SiteDependencies> {
  const [p] = await db
    .select({ n: count() })
    .from(prefixes)
    .where(and(eq(prefixes.siteId, siteId), isNull(prefixes.deletedAt)));
  const [v] = await db
    .select({ n: count() })
    .from(vlans)
    .where(and(eq(vlans.siteId, siteId), isNull(vlans.deletedAt)));
  const [t] = await db
    .select({ n: count() })
    .from(vpnTunnels)
    .where(or(eq(vpnTunnels.siteAId, siteId), eq(vpnTunnels.siteBId, siteId)));
  return { prefixes: p?.n ?? 0, vlans: v?.n ?? 0, tunnels: t?.n ?? 0 };
}
