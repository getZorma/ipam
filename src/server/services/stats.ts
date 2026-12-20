/**
 * Statistik-Service (AP-15, Plan A §3.4).
 *
 * - IPv4-Netz: (belegte Adressen außerhalb der DHCP-Bereiche + Größe der DHCP-Bereiche) /
 *   nutzbare Adressen (`usableSize` aus AP-01).
 * - IPv6-Netz: nur Anzahl belegter Adressen (`unit = 'count'`, kein Prozentwert).
 * - Standort, Kunde, gesamt: aggregiert über die Netze, getrennt nach Familie.
 *
 * Alle Zählungen laufen über die Sichtbarkeitsfilter. Kundenakteure erhalten Auslastungen nur
 * für Netze, die ihnen gehören – in geteilten Netzen verriete die Belegung fremde Adressen.
 * Dashboard-Werte werden kurz gecacht; der Schlüssel enthält die Sichtbarkeit (Scope).
 */
import 'server-only';
import { requirePermission } from '../authz/can';
import type { Actor } from '../authz/types';
import { type Visibility, visibilityFor } from '../authz/visibility';
import type { Id } from '../contracts/common';
import type { UsageDto } from '../contracts/prefixes';
import type {
  FamilyStats,
  ScopedStatsDto,
  StatsOverviewDto,
  StatsService,
} from '../contracts/search';
import { bufferToIp } from '../db/binary';
import { ForbiddenError, NotFoundError } from '../errors';
import { findCustomer, findSite, readDb } from '../repo/base';
import * as repo from '../repo/stats-repo';
import { usableSize } from '@/lib/ip/algorithms';
import { makePrefix } from '@/lib/ip/core';

/** Lebensdauer der Dashboard-Werte. */
export const STATS_CACHE_TTL_MS = 30_000;
const TOP_NETWORKS = 10;

const cache = new Map<string, { expires: number; value: unknown }>();

/** Cache leeren (Tests, nach Massenänderungen). */
export function clearStatsCache(): void {
  cache.clear();
}

/** Scope-Schlüssel: gleiche Sichtbarkeit ⇒ gleiche Zahlen. */
function visibilityKey(actor: Actor, visibility: Visibility): string {
  switch (visibility.kind) {
    case 'all':
      return `${actor.type}:all`;
    case 'none':
      return `${actor.type}:none`;
    case 'sites':
      return `${actor.type}:sites:${[...visibility.siteIds].sort((a, b) => a - b).join(',')}`;
    case 'customers':
      return `${actor.type}:customers:${[...visibility.customerIds].sort((a, b) => a - b).join(',')}`;
  }
}

async function cached<T>(key: string, compute: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.value as T;
  const value = await compute();
  cache.set(key, { expires: now + STATS_CACHE_TTL_MS, value });
  if (cache.size > 500) {
    for (const [k, v] of cache) if (v.expires <= now) cache.delete(k);
  }
  return value;
}

function percent(used: bigint, total: bigint): number | null {
  if (total <= 0n) return null;
  const capped = used > total ? total : used;
  return Number((capped * 1000n) / total) / 10;
}

interface NetworkUsage {
  row: repo.NetworkUsageRow;
  used: bigint;
  usable: bigint;
  usage: UsageDto;
}

async function computeNetworkUsage(rows: readonly repo.NetworkUsageRow[]): Promise<NetworkUsage[]> {
  const ranges = await repo.dhcpRangesOf(
    readDb(),
    rows.filter((r) => r.family === 4).map((r) => r.id),
  );
  const dhcpSize = new Map<number, bigint>();
  for (const range of ranges) {
    const size = bufferToIp(range.family, range.end) - bufferToIp(range.family, range.start) + 1n;
    dhcpSize.set(range.prefixId, (dhcpSize.get(range.prefixId) ?? 0n) + size);
  }
  return rows.map((row) => {
    if (row.family === 6) {
      const used = BigInt(row.occupied);
      return {
        row,
        used,
        usable: 0n,
        usage: { unit: 'count', used: used.toString(), total: null, percent: null },
      };
    }
    const prefix = makePrefix(4, bufferToIp(4, row.start), row.prefixLen);
    const usable = usableSize(prefix);
    const raw = BigInt(row.occupied) + (dhcpSize.get(row.id) ?? 0n);
    const used = raw > usable ? usable : raw;
    return {
      row,
      used,
      usable,
      usage: {
        unit: 'addresses',
        used: used.toString(),
        total: usable.toString(),
        percent: percent(used, usable),
      },
    };
  });
}

/** Kundenakteure: Auslastung nur für eigene Netze. */
function ownedBy(actor: Actor, visibility: Visibility): readonly number[] | undefined {
  if (actor.type !== 'customer') return undefined;
  return visibility.kind === 'customers' ? visibility.customerIds : [];
}

async function familyStats(
  actor: Actor,
  visibility: Visibility,
  scope: repo.StatsScope,
): Promise<{ families: FamilyStats[]; usage: NetworkUsage[] }> {
  const db = readDb();
  const [prefixCounts, addressCounts, rows] = await Promise.all([
    repo.prefixCounts(db, visibility, scope),
    repo.addressCounts(db, visibility, scope),
    repo.networkUsageRows(db, visibility, { ...scope, ownedBy: ownedBy(actor, visibility) }),
  ]);
  const usage = await computeNetworkUsage(rows);
  const families = ([4, 6] as const).map((family): FamilyStats => {
    const count = (kind: 'container' | 'network') =>
      prefixCounts.find((c) => c.family === family && c.kind === kind)?.count ?? 0;
    const nets = usage.filter((u) => u.row.family === family);
    const used = nets.reduce((sum, u) => sum + u.used, 0n);
    const usable = nets.reduce((sum, u) => sum + u.usable, 0n);
    return {
      family,
      containerCount: count('container'),
      networkCount: count('network'),
      addressCount: String(addressCounts.find((c) => c.family === family)?.count ?? 0),
      usage:
        family === 4
          ? {
              unit: 'addresses',
              used: used.toString(),
              total: usable.toString(),
              percent: percent(used, usable),
            }
          : { unit: 'count', used: used.toString(), total: null, percent: null },
    };
  });
  return { families, usage };
}

export const statsService: StatsService = {
  async overview(actor): Promise<StatsOverviewDto> {
    requirePermission(actor, 'prefix.read');
    const visibility = visibilityFor(actor);
    return cached(`overview:${visibilityKey(actor, visibility)}`, async () => {
      const { families, usage } = await familyStats(actor, visibility, {});
      const staff = actor.type === 'staff';
      const [siteCount, customerCount] = staff
        ? await Promise.all([
            repo.countSites(readDb(), visibility),
            repo.countCustomers(readDb(), visibility),
          ])
        : [null, null];
      const topNetworks = usage
        .filter((u) => u.row.family === 4 && u.usage.percent !== null)
        .sort(
          (a, b) =>
            (b.usage.percent ?? 0) - (a.usage.percent ?? 0) ||
            Number(b.used - a.used) ||
            a.row.id - b.row.id,
        )
        .slice(0, TOP_NETWORKS)
        .map((u) => ({ id: u.row.id, cidr: u.row.cidr, name: u.row.name, usage: u.usage }));
      return {
        families,
        siteCount,
        customerCount,
        topNetworks,
        generatedAt: new Date().toISOString(),
      };
    });
  },

  async site(actor, siteId: Id): Promise<ScopedStatsDto> {
    if (actor.type !== 'staff') throw new ForbiddenError({ details: { permission: 'site.read' } });
    requirePermission(actor, 'site.read');
    const visibility = visibilityFor(actor);
    const site = await findSite(readDb(), visibility, siteId);
    if (!site) throw new NotFoundError('site');
    requirePermission(actor, 'site.read', { siteId: site.id });
    return cached(`site:${site.id}:${visibilityKey(actor, visibility)}`, async () => ({
      id: site.id,
      label: `${site.code} – ${site.name}`,
      families: (await familyStats(actor, visibility, { siteId: site.id })).families,
      generatedAt: new Date().toISOString(),
    }));
  },

  async customer(actor, customerId: Id): Promise<ScopedStatsDto> {
    requirePermission(actor, 'customer.read');
    const visibility = visibilityFor(actor);
    const customer = await findCustomer(readDb(), visibility, customerId);
    if (!customer) throw new NotFoundError('customer');
    requirePermission(actor, 'customer.read', { customerId: customer.id });
    return cached(`customer:${customer.id}:${visibilityKey(actor, visibility)}`, async () => ({
      id: customer.id,
      label: customer.name,
      families: (await familyStats(actor, visibility, { customerId: customer.id })).families,
      generatedAt: new Date().toISOString(),
    }));
  },

  async networkUsage(actor, networkIds) {
    requirePermission(actor, 'prefix.read');
    const ids = [...new Set(networkIds)].slice(0, 1000);
    if (ids.length === 0) return {};
    const visibility = visibilityFor(actor);
    const rows = await repo.networkUsageRows(readDb(), visibility, {
      networkIds: ids,
      ownedBy: ownedBy(actor, visibility),
    });
    const result: Record<Id, UsageDto> = {};
    for (const u of await computeNetworkUsage(rows)) result[u.row.id] = u.usage;
    return result;
  },
};
