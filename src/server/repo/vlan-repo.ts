/** Repo VLANs (AP-04). */
import 'server-only';
import { type SQL, and, asc, count, eq, isNull, like, or, sql } from 'drizzle-orm';
import type { Visibility } from '../authz/visibility';
import type { DbOrTx, Tx } from '../db/client';
import { networkSettings, prefixes, sites, vlans } from '../db/schema';
import type { SiteRow, VlanRow } from './rows';
import { likeEscape } from './site-repo';
import { vlanVisibility } from './visibility-filters';

export interface VlanWithSite {
  vlan: VlanRow;
  site: Pick<SiteRow, 'id' | 'code' | 'name'>;
  networkCount: number;
}

export interface VlanListFilter {
  siteId?: number;
  q?: string;
  includeDeleted?: boolean;
  limit: number;
  after?: { siteCode: string; vid: number; id: number } | null;
}

const siteCols = { id: sites.id, code: sites.code, name: sites.name };

const networkCountSql = sql<number>`(SELECT COUNT(*) FROM ${networkSettings} INNER JOIN ${prefixes} ON ${prefixes.id} = ${networkSettings.prefixId} WHERE ${networkSettings.vlanId} = ${vlans.id} AND ${prefixes.deletedAt} IS NULL)`;

/** Eine Seite VLANs, sortiert nach Standortcode, VID, ID (Keyset); liest `limit + 1` Zeilen. */
export async function listVlans(
  db: DbOrTx,
  visibility: Visibility,
  filter: VlanListFilter,
): Promise<VlanWithSite[]> {
  const conditions: (SQL | undefined)[] = [vlanVisibility(visibility)];
  if (!filter.includeDeleted) conditions.push(isNull(vlans.deletedAt));
  if (filter.siteId) conditions.push(eq(vlans.siteId, filter.siteId));
  if (filter.q) {
    const pattern = `%${likeEscape(filter.q)}%`;
    const asVid = /^\d+$/.test(filter.q) ? eq(vlans.vid, Number(filter.q)) : undefined;
    conditions.push(or(like(vlans.name, pattern), like(sites.code, pattern), asVid));
  }
  if (filter.after) {
    const a = filter.after;
    conditions.push(
      or(
        sql`${sites.code} > ${a.siteCode}`,
        and(eq(sites.code, a.siteCode), sql`${vlans.vid} > ${a.vid}`),
        and(eq(sites.code, a.siteCode), eq(vlans.vid, a.vid), sql`${vlans.id} > ${a.id}`),
      ),
    );
  }
  const rows = await db
    .select({ vlan: vlans, site: siteCols, networkCount: networkCountSql })
    .from(vlans)
    .innerJoin(sites, eq(sites.id, vlans.siteId))
    .where(and(...conditions))
    .orderBy(asc(sites.code), asc(vlans.vid), asc(vlans.id))
    .limit(filter.limit + 1);
  return rows.map((r) => ({ ...r, networkCount: Number(r.networkCount) }));
}

/** VLANs eines Standorts (nur aktive; Auswahl in „Netz bearbeiten“). */
export async function listVlansForSite(
  db: DbOrTx,
  visibility: Visibility,
  siteId: number,
): Promise<VlanRow[]> {
  return db
    .select()
    .from(vlans)
    .where(and(eq(vlans.siteId, siteId), isNull(vlans.deletedAt), vlanVisibility(visibility)))
    .orderBy(asc(vlans.vid), asc(vlans.id));
}

export async function findVlanWithSite(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
  options: { includeDeleted?: boolean } = {},
): Promise<VlanWithSite | null> {
  const [row] = await db
    .select({ vlan: vlans, site: siteCols, networkCount: networkCountSql })
    .from(vlans)
    .innerJoin(sites, eq(sites.id, vlans.siteId))
    .where(
      and(
        eq(vlans.id, id),
        options.includeDeleted ? undefined : isNull(vlans.deletedAt),
        vlanVisibility(visibility),
      ),
    )
    .limit(1);
  return row ? { ...row, networkCount: Number(row.networkCount) } : null;
}

export interface NewVlan {
  siteId: number;
  vid: number;
  name: string;
  description?: string | null;
}

export async function insertVlan(tx: Tx, row: NewVlan, actorId: number | null): Promise<number> {
  const [result] = await tx
    .insert(vlans)
    .values({ ...row, createdBy: actorId, updatedBy: actorId })
    .$returningId();
  return result!.id;
}

export async function updateVlan(
  tx: Tx,
  id: number,
  patch: Partial<Omit<NewVlan, 'siteId'>>,
  actorId: number | null,
): Promise<void> {
  await tx
    .update(vlans)
    .set({ ...patch, updatedBy: actorId })
    .where(eq(vlans.id, id));
}

export async function setVlanDeleted(
  tx: Tx,
  id: number,
  deleted: boolean,
  actorId: number | null,
): Promise<void> {
  await tx
    .update(vlans)
    .set(
      deleted
        ? { deletedAt: new Date(), deletedBy: actorId, updatedBy: actorId }
        : { deletedAt: null, deletedBy: null, updatedBy: actorId },
    )
    .where(eq(vlans.id, id));
}

export async function lockVlan(tx: Tx, id: number): Promise<VlanRow | null> {
  const [row] = await tx.select().from(vlans).where(eq(vlans.id, id)).for('update');
  return row ?? null;
}

/** Existiert ein aktives VLAN mit dieser VID am Standort? */
export async function liveVidTaken(
  tx: Tx,
  siteId: number,
  vid: number,
  exceptId: number,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: vlans.id })
    .from(vlans)
    .where(
      and(
        eq(vlans.siteId, siteId),
        eq(vlans.vid, vid),
        eq(vlans.live, 1),
        sql`${vlans.id} <> ${exceptId}`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** Anzahl aktiver Netze, die das VLAN verwenden. */
export async function vlanNetworkCount(db: DbOrTx, vlanId: number): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(networkSettings)
    .innerJoin(prefixes, eq(prefixes.id, networkSettings.prefixId))
    .where(and(eq(networkSettings.vlanId, vlanId), isNull(prefixes.deletedAt)));
  return row?.n ?? 0;
}
