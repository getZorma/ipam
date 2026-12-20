/**
 * Statistik (AP-15, Plan A §3.4): gruppierte Zählungen über die Sichtbarkeitsfilter.
 * Größen werden im Service in `bigint` gerechnet; dieses Repo liefert nur Zählungen und Bereiche.
 */
import 'server-only';
import { type SQL, and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Visibility } from '../authz/visibility';
import type { DbOrTx } from '../db/client';
import { customers, dhcpRanges, ipAddresses, prefixes, sites } from '../db/schema';
import {
  addressVisibility,
  customerVisibility,
  prefixVisibility,
  siteVisibility,
} from './visibility-filters';

/** Zusätzliche Eingrenzung (Standort- bzw. Kundenstatistik). */
export interface StatsScope {
  siteId?: number;
  /** Kunde: Prefixe mit `effective_customer_id`, Adressen zusätzlich über `customer_id`. */
  customerId?: number;
}

function prefixScope(scope: StatsScope): SQL | undefined {
  return and(
    scope.siteId !== undefined ? eq(prefixes.siteId, scope.siteId) : undefined,
    scope.customerId !== undefined ? eq(prefixes.effectiveCustomerId, scope.customerId) : undefined,
  );
}

function addressScope(scope: StatsScope): SQL | undefined {
  return and(
    scope.siteId !== undefined ? eq(prefixes.siteId, scope.siteId) : undefined,
    scope.customerId !== undefined
      ? or(
          eq(ipAddresses.customerId, scope.customerId),
          eq(prefixes.effectiveCustomerId, scope.customerId),
        )
      : undefined,
  );
}

/** Anzahl lebender Prefixe je Familie und Art. */
export async function prefixCounts(
  db: DbOrTx,
  visibility: Visibility,
  scope: StatsScope = {},
): Promise<Array<{ family: 4 | 6; kind: 'container' | 'network'; count: number }>> {
  const rows = await db
    .select({ family: prefixes.family, kind: prefixes.kind, count: sql<number>`COUNT(*)` })
    .from(prefixes)
    .where(and(isNull(prefixes.deletedAt), prefixVisibility(visibility), prefixScope(scope)))
    .groupBy(prefixes.family, prefixes.kind);
  return rows.map((r) => ({ ...r, count: Number(r.count) }));
}

/** Anzahl sichtbarer Adresszeilen je Familie (Gateways eingeschlossen). */
export async function addressCounts(
  db: DbOrTx,
  visibility: Visibility,
  scope: StatsScope = {},
): Promise<Array<{ family: 4 | 6; count: number }>> {
  const rows = await db
    .select({ family: ipAddresses.family, count: sql<number>`COUNT(*)` })
    .from(ipAddresses)
    .innerJoin(prefixes, eq(prefixes.id, ipAddresses.prefixId))
    .where(and(isNull(prefixes.deletedAt), addressVisibility(visibility), addressScope(scope)))
    .groupBy(ipAddresses.family);
  return rows.map((r) => ({ ...r, count: Number(r.count) }));
}

export interface NetworkUsageRow {
  id: number;
  family: 4 | 6;
  prefixLen: number;
  start: Buffer;
  cidr: string;
  name: string | null;
  /** Belegte Adressen außerhalb der DHCP-Bereiche (DHCP-Bereiche zählen als Ganzes). */
  occupied: number;
}

/**
 * Netze mit Belegungszählung – eine gruppierte Abfrage (Index `(prefix_id, address)`).
 * @param ownedBy nur Netze dieser Kunden (`effective_customer_id`); Kundenakteure erhalten keine
 *   Belegung geteilter Netze, sonst ließe sich die Zahl fremder Adressen ableiten.
 */
export async function networkUsageRows(
  db: DbOrTx,
  visibility: Visibility,
  options: StatsScope & { networkIds?: readonly number[]; ownedBy?: readonly number[] } = {},
): Promise<NetworkUsageRow[]> {
  if (options.networkIds && options.networkIds.length === 0) return [];
  if (options.ownedBy && options.ownedBy.length === 0) return [];
  // In der SELECT-Liste rendert Drizzle Spalten unqualifiziert (`id`) – die Korrelation braucht
  // deshalb den ausgeschriebenen Tabellennamen.
  const networkId = sql`${prefixes}.${sql.identifier('id')}`;
  const occupied = sql<number>`(
    SELECT COUNT(*) FROM ${ipAddresses} a
    WHERE a.prefix_id = ${networkId}
      AND NOT EXISTS (
        SELECT 1 FROM ${dhcpRanges} d
        WHERE d.prefix_id = ${networkId} AND a.address BETWEEN d.ip_start AND d.ip_end
      )
  )`;
  const rows = await db
    .select({
      id: prefixes.id,
      family: prefixes.family,
      prefixLen: prefixes.prefixLen,
      start: prefixes.start,
      cidr: prefixes.cidr,
      name: prefixes.name,
      occupied,
    })
    .from(prefixes)
    .where(
      and(
        eq(prefixes.kind, 'network'),
        isNull(prefixes.deletedAt),
        prefixVisibility(visibility),
        prefixScope(options),
        options.networkIds ? inArray(prefixes.id, [...options.networkIds]) : undefined,
        options.ownedBy ? inArray(prefixes.effectiveCustomerId, [...options.ownedBy]) : undefined,
      ),
    );
  return rows.map((r) => ({ ...r, occupied: Number(r.occupied) }));
}

/** DHCP-Bereiche der Netze (Größen rechnet der Service). Nur nach sichtbarem Netz aufrufen. */
export async function dhcpRangesOf(
  db: DbOrTx,
  networkIds: readonly number[],
): Promise<Array<{ prefixId: number; family: 4 | 6; start: Buffer; end: Buffer }>> {
  if (networkIds.length === 0) return [];
  return db
    .select({
      prefixId: dhcpRanges.prefixId,
      family: dhcpRanges.family,
      start: dhcpRanges.start,
      end: dhcpRanges.end,
    })
    .from(dhcpRanges)
    .where(inArray(dhcpRanges.prefixId, [...networkIds]));
}

export async function countSites(db: DbOrTx, visibility: Visibility): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(sites)
    .where(and(isNull(sites.deletedAt), siteVisibility(visibility)));
  return Number(row?.count ?? 0);
}

export async function countCustomers(db: DbOrTx, visibility: Visibility): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(customers)
    .where(and(isNull(customers.deletedAt), customerVisibility(visibility)));
  return Number(row?.count ?? 0);
}
