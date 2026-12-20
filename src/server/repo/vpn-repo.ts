/**
 * VPN-Dokumentation (AP-B4): Pools, Tunnel, Endpunkte, Routen.
 *
 * Sichtbarkeit: Das VPN-Modul gibt es nur für Betreiber. Kunden (`customers`) und Akteure ohne
 * Rollen sehen nichts; Betreiber mit Standort-Scope sehen Tunnel, deren Seite A oder B an einem
 * ihrer Standorte liegt, sowie alle (standortlosen) Pools.
 */
import 'server-only';
import { type SQL, and, asc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Visibility } from '../authz/visibility';
import type { VpnRouteDirection, VpnRouteKind, VpnTunnelStatus } from '../contracts/enums';
import type { DbOrTx, Tx } from '../db/client';
import {
  networkGateways,
  prefixes,
  sites,
  vpnEndpoints,
  vpnRoutes,
  vpnTransferPools,
  vpnTunnels,
} from '../db/schema';
import type { PrefixRow, SiteRow, VpnTransferPoolRow, VpnTunnelRow } from './rows';

export type VpnEndpointRow = typeof vpnEndpoints.$inferSelect;
export type NewVpnEndpointRow = typeof vpnEndpoints.$inferInsert;
export type VpnRouteRow = typeof vpnRoutes.$inferSelect;
export type NewVpnRouteRow = typeof vpnRoutes.$inferInsert;
export type NewVpnTunnelRow = typeof vpnTunnels.$inferInsert;
export type NewVpnPoolRow = typeof vpnTransferPools.$inferInsert;

const NOTHING = sql`FALSE`;

/** Pools sind standortlos: sichtbar für alle Betreiber mit Rollen. */
function poolVisibility(visibility: Visibility): SQL | undefined {
  return visibility.kind === 'all' || visibility.kind === 'sites' ? undefined : NOTHING;
}

/** Tunnel: Standort-Scope sieht Tunnel mit einer Seite an einem eigenen Standort. */
export function tunnelVisibility(visibility: Visibility): SQL | undefined {
  switch (visibility.kind) {
    case 'all':
      return undefined;
    case 'sites':
      return or(
        inArray(vpnTunnels.siteAId, [...visibility.siteIds]),
        inArray(vpnTunnels.siteBId, [...visibility.siteIds]),
      );
    case 'customers':
    case 'none':
      return NOTHING;
  }
}

// --- Pools ------------------------------------------------------------------------------

export interface PoolWithPrefix {
  pool: VpnTransferPoolRow;
  prefix: PrefixRow;
}

export async function listPools(db: DbOrTx, visibility: Visibility): Promise<PoolWithPrefix[]> {
  return db
    .select({ pool: vpnTransferPools, prefix: prefixes })
    .from(vpnTransferPools)
    .innerJoin(prefixes, eq(prefixes.id, vpnTransferPools.prefixId))
    .where(poolVisibility(visibility))
    .orderBy(asc(vpnTransferPools.family), asc(vpnTransferPools.name));
}

export async function findPool(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
): Promise<PoolWithPrefix | null> {
  const [row] = await db
    .select({ pool: vpnTransferPools, prefix: prefixes })
    .from(vpnTransferPools)
    .innerJoin(prefixes, eq(prefixes.id, vpnTransferPools.prefixId))
    .where(and(eq(vpnTransferPools.id, id), poolVisibility(visibility)))
    .limit(1);
  return row ?? null;
}

export async function lockPool(tx: Tx, id: number): Promise<VpnTransferPoolRow | null> {
  const [row] = await tx
    .select()
    .from(vpnTransferPools)
    .where(eq(vpnTransferPools.id, id))
    .for('update');
  return row ?? null;
}

export async function findDefaultPool(
  db: DbOrTx,
  visibility: Visibility,
  family: 4 | 6,
): Promise<PoolWithPrefix | null> {
  const [row] = await db
    .select({ pool: vpnTransferPools, prefix: prefixes })
    .from(vpnTransferPools)
    .innerJoin(prefixes, eq(prefixes.id, vpnTransferPools.prefixId))
    .where(
      and(
        eq(vpnTransferPools.family, family),
        eq(vpnTransferPools.isDefault, true),
        poolVisibility(visibility),
      ),
    )
    .orderBy(asc(vpnTransferPools.id))
    .limit(1);
  return row ?? null;
}

export async function findPoolByPrefix(db: DbOrTx, prefixId: number) {
  const [row] = await db
    .select({ id: vpnTransferPools.id })
    .from(vpnTransferPools)
    .where(eq(vpnTransferPools.prefixId, prefixId))
    .limit(1);
  return row ?? null;
}

export async function findPoolByName(db: DbOrTx, name: string, exceptId?: number) {
  const [row] = await db
    .select({ id: vpnTransferPools.id })
    .from(vpnTransferPools)
    .where(
      and(
        eq(vpnTransferPools.name, name),
        exceptId ? sql`${vpnTransferPools.id} <> ${exceptId}` : undefined,
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function insertPool(tx: Tx, row: NewVpnPoolRow): Promise<number> {
  const [result] = await tx.insert(vpnTransferPools).values(row).$returningId();
  return result!.id;
}

export async function updatePool(
  tx: Tx,
  id: number,
  values: Partial<NewVpnPoolRow>,
): Promise<void> {
  await tx.update(vpnTransferPools).set(values).where(eq(vpnTransferPools.id, id));
}

/** Nur ein Standardpool je Familie. */
export async function clearDefaultPool(tx: Tx, family: 4 | 6, exceptId: number): Promise<void> {
  await tx
    .update(vpnTransferPools)
    .set({ isDefault: false })
    .where(
      and(
        eq(vpnTransferPools.family, family),
        eq(vpnTransferPools.isDefault, true),
        sql`${vpnTransferPools.id} <> ${exceptId}`,
      ),
    );
}

export async function deletePool(tx: Tx, id: number): Promise<void> {
  await tx.delete(vpnTransferPools).where(eq(vpnTransferPools.id, id));
}

export async function countTunnelsUsingPool(db: DbOrTx, poolId: number): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(vpnTunnels)
    .where(eq(vpnTunnels.transferPoolId, poolId));
  return Number(row?.n ?? 0);
}

/** Belegung der Pool-Container: Anzahl direkter Kinder je Präfixlänge. */
export async function poolChildCounts(
  db: DbOrTx,
  prefixIds: readonly number[],
): Promise<Array<{ parentId: number; prefixLen: number; count: number }>> {
  if (prefixIds.length === 0) return [];
  const rows = await db
    .select({
      parentId: prefixes.parentId,
      prefixLen: prefixes.prefixLen,
      count: sql<number>`COUNT(*)`,
    })
    .from(prefixes)
    .where(and(inArray(prefixes.parentId, [...prefixIds]), isNull(prefixes.deletedAt)))
    .groupBy(prefixes.parentId, prefixes.prefixLen);
  return rows.map((r) => ({
    parentId: r.parentId!,
    prefixLen: r.prefixLen,
    count: Number(r.count),
  }));
}

// --- Tunnel -----------------------------------------------------------------------------

export interface TunnelListFilter {
  siteId?: number;
  status?: VpnTunnelStatus;
  q?: string;
  after?: { name: string; id: number } | null;
  limit: number;
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Keyset-Liste nach (name, id); liest `limit + 1` Zeilen. */
export async function listTunnels(
  db: DbOrTx,
  visibility: Visibility,
  filter: TunnelListFilter,
): Promise<VpnTunnelRow[]> {
  return db
    .select()
    .from(vpnTunnels)
    .where(
      and(
        tunnelVisibility(visibility),
        filter.siteId
          ? or(eq(vpnTunnels.siteAId, filter.siteId), eq(vpnTunnels.siteBId, filter.siteId))
          : undefined,
        filter.status ? eq(vpnTunnels.status, filter.status) : undefined,
        filter.q ? sql`${vpnTunnels.name} LIKE ${`%${escapeLike(filter.q)}%`}` : undefined,
        filter.after
          ? or(
              gt(vpnTunnels.name, filter.after.name),
              and(eq(vpnTunnels.name, filter.after.name), gt(vpnTunnels.id, filter.after.id)),
            )
          : undefined,
      ),
    )
    .orderBy(asc(vpnTunnels.name), asc(vpnTunnels.id))
    .limit(filter.limit + 1);
}

export async function listTunnelsForSite(
  db: DbOrTx,
  visibility: Visibility,
  siteId: number,
): Promise<VpnTunnelRow[]> {
  return db
    .select()
    .from(vpnTunnels)
    .where(
      and(
        tunnelVisibility(visibility),
        or(eq(vpnTunnels.siteAId, siteId), eq(vpnTunnels.siteBId, siteId)),
      ),
    )
    .orderBy(asc(vpnTunnels.name), asc(vpnTunnels.id));
}

export async function findTunnel(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
): Promise<VpnTunnelRow | null> {
  const [row] = await db
    .select()
    .from(vpnTunnels)
    .where(and(eq(vpnTunnels.id, id), tunnelVisibility(visibility)))
    .limit(1);
  return row ?? null;
}

export async function lockTunnel(tx: Tx, id: number): Promise<VpnTunnelRow | null> {
  const [row] = await tx.select().from(vpnTunnels).where(eq(vpnTunnels.id, id)).for('update');
  return row ?? null;
}

export async function findTunnelByName(db: DbOrTx, name: string, exceptId?: number) {
  const [row] = await db
    .select({ id: vpnTunnels.id })
    .from(vpnTunnels)
    .where(
      and(eq(vpnTunnels.name, name), exceptId ? sql`${vpnTunnels.id} <> ${exceptId}` : undefined),
    )
    .limit(1);
  return row ?? null;
}

export async function insertTunnel(tx: Tx, row: NewVpnTunnelRow): Promise<number> {
  const [result] = await tx.insert(vpnTunnels).values(row).$returningId();
  return result!.id;
}

/** @returns `false` ⇒ Version passt nicht mehr. */
export async function updateTunnel(
  tx: Tx,
  id: number,
  expectedVersion: number,
  values: Partial<NewVpnTunnelRow>,
): Promise<boolean> {
  const [result] = await tx
    .update(vpnTunnels)
    .set({ ...values, version: sql`${vpnTunnels.version} + 1` })
    .where(and(eq(vpnTunnels.id, id), eq(vpnTunnels.version, expectedVersion)));
  return result.affectedRows === 1;
}

export async function deleteTunnel(tx: Tx, id: number): Promise<void> {
  // Endpunkte und Routen per ON DELETE CASCADE.
  await tx.delete(vpnTunnels).where(eq(vpnTunnels.id, id));
}

export async function replaceEndpoints(
  tx: Tx,
  tunnelId: number,
  rows: readonly Omit<NewVpnEndpointRow, 'tunnelId'>[],
): Promise<void> {
  await tx.delete(vpnEndpoints).where(eq(vpnEndpoints.tunnelId, tunnelId));
  if (rows.length) await tx.insert(vpnEndpoints).values(rows.map((r) => ({ ...r, tunnelId })));
}

export async function replaceRoutes(
  tx: Tx,
  tunnelId: number,
  rows: readonly Omit<NewVpnRouteRow, 'tunnelId'>[],
): Promise<void> {
  await tx.delete(vpnRoutes).where(eq(vpnRoutes.tunnelId, tunnelId));
  if (rows.length) await tx.insert(vpnRoutes).values(rows.map((r) => ({ ...r, tunnelId })));
}

export interface TunnelDetails {
  endpoints: VpnEndpointRow[];
  routes: Array<{ route: VpnRouteRow; prefix: PrefixRow | null }>;
}

/** Endpunkte und Routen mehrerer Tunnel (für DTOs). Nur nach sichtbarem Tunnel aufrufen. */
export async function loadTunnelDetails(
  db: DbOrTx,
  tunnelIds: readonly number[],
): Promise<Map<number, TunnelDetails>> {
  const result = new Map<number, TunnelDetails>();
  if (tunnelIds.length === 0) return result;
  for (const id of tunnelIds) result.set(id, { endpoints: [], routes: [] });
  const endpoints = await db
    .select()
    .from(vpnEndpoints)
    .where(inArray(vpnEndpoints.tunnelId, [...tunnelIds]));
  for (const endpoint of endpoints) result.get(endpoint.tunnelId)?.endpoints.push(endpoint);
  const routes = await db
    .select({ route: vpnRoutes, prefix: prefixes })
    .from(vpnRoutes)
    .leftJoin(prefixes, eq(prefixes.id, vpnRoutes.prefixId))
    .where(inArray(vpnRoutes.tunnelId, [...tunnelIds]))
    .orderBy(asc(vpnRoutes.id));
  for (const row of routes) result.get(row.route.tunnelId)?.routes.push(row);
  return result;
}

/** Referenzdaten (Standorte, Pools, Prefixe) für DTOs – ungefiltert nach IDs. */
export async function sitesByIds(db: DbOrTx, ids: readonly number[]): Promise<SiteRow[]> {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(sites)
    .where(inArray(sites.id, [...new Set(ids)]));
}

export async function poolsByIds(db: DbOrTx, ids: readonly number[]) {
  if (ids.length === 0) return [];
  return db
    .select({ id: vpnTransferPools.id, name: vpnTransferPools.name })
    .from(vpnTransferPools)
    .where(inArray(vpnTransferPools.id, [...new Set(ids)]));
}

export async function prefixesByIds(db: DbOrTx, ids: readonly number[]): Promise<PrefixRow[]> {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(prefixes)
    .where(inArray(prefixes.id, [...new Set(ids)]));
}

/** Gateway samt Standort seines Netzes (Validierung des Endpunkts). */
export async function findGatewaySite(
  db: DbOrTx,
  gatewayId: number,
): Promise<{ gatewayId: number; siteId: number | null } | null> {
  const [row] = await db
    .select({ gatewayId: networkGateways.id, siteId: prefixes.siteId })
    .from(networkGateways)
    .innerJoin(prefixes, eq(prefixes.id, networkGateways.prefixId))
    .where(and(eq(networkGateways.id, gatewayId), isNull(prefixes.deletedAt)))
    .limit(1);
  return row ?? null;
}

// --- Daten für die Überschneidungsprüfung -----------------------------------------------

export interface GraphTunnel {
  id: number;
  siteAId: number;
  siteBId: number;
  transit: boolean;
  status: VpnTunnelStatus;
}

export interface GraphRoute {
  id: number;
  tunnelId: number;
  direction: VpnRouteDirection;
  kind: VpnRouteKind;
  nat: boolean;
  family: 4 | 6;
  start: Buffer;
  end: Buffer;
  cidr: string;
  prefixId: number | null;
}

export interface GraphSitePrefix {
  id: number;
  siteId: number;
  family: 4 | 6;
  start: Buffer;
  end: Buffer;
  cidr: string;
}

/**
 * Alle Tunnel, Routen und Standort-Prefixe für die Überschneidungsprüfung. Die Prüfung muss
 * das gesamte Netz kennen; die Ergebnisse filtert der Service nach Sichtbarkeit des Akteurs.
 * Deshalb verlangt die Funktion eine System-Sichtbarkeit (`kind = 'all'`).
 */
export async function loadOverlapGraph(
  db: DbOrTx,
  visibility: Visibility,
): Promise<{ tunnels: GraphTunnel[]; routes: GraphRoute[]; sitePrefixes: GraphSitePrefix[] }> {
  if (visibility.kind !== 'all') throw new Error('loadOverlapGraph verlangt systemVisibility()');
  const tunnels = await db
    .select({
      id: vpnTunnels.id,
      siteAId: vpnTunnels.siteAId,
      siteBId: vpnTunnels.siteBId,
      transit: vpnTunnels.transit,
      status: vpnTunnels.status,
    })
    .from(vpnTunnels)
    .where(inArray(vpnTunnels.status, ['planned', 'active']));
  const tunnelIds = tunnels.map((t) => t.id);

  const routes: GraphRoute[] = [];
  if (tunnelIds.length) {
    const rows = await db
      .select({ route: vpnRoutes, prefix: prefixes })
      .from(vpnRoutes)
      .leftJoin(prefixes, and(eq(prefixes.id, vpnRoutes.prefixId), isNull(prefixes.deletedAt)))
      .where(inArray(vpnRoutes.tunnelId, tunnelIds));
    for (const { route, prefix } of rows) {
      if (route.kind === 'custom') {
        if (!route.family || !route.start || !route.end || !route.cidr) continue;
        routes.push({
          id: route.id,
          tunnelId: route.tunnelId,
          direction: route.direction,
          kind: route.kind,
          nat: route.nat,
          family: route.family,
          start: route.start,
          end: route.end,
          cidr: route.cidr,
          prefixId: null,
        });
      } else if (prefix) {
        routes.push({
          id: route.id,
          tunnelId: route.tunnelId,
          direction: route.direction,
          kind: route.kind,
          nat: route.nat,
          family: prefix.family,
          start: prefix.start,
          end: prefix.end,
          cidr: prefix.cidr,
          prefixId: prefix.id,
        });
      }
    }
  }

  const siteIds = [...new Set(tunnels.flatMap((t) => [t.siteAId, t.siteBId]))];
  return { tunnels, routes, sitePrefixes: await sitePrefixesOf(db, siteIds) };
}

/** Lebende Prefixe der Standorte (Bereichsspalten für die Prüfung). */
export async function sitePrefixesOf(
  db: DbOrTx,
  siteIds: readonly number[],
): Promise<GraphSitePrefix[]> {
  if (siteIds.length === 0) return [];
  const rows = await db
    .select({
      id: prefixes.id,
      siteId: prefixes.siteId,
      family: prefixes.family,
      start: prefixes.start,
      end: prefixes.end,
      cidr: prefixes.cidr,
    })
    .from(prefixes)
    .where(and(inArray(prefixes.siteId, [...siteIds]), isNull(prefixes.deletedAt)))
    .orderBy(asc(prefixes.family), asc(prefixes.start), asc(prefixes.prefixLen));
  return rows.map((r) => ({ ...r, siteId: r.siteId! }));
}
