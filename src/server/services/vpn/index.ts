/**
 * VPN-Service (AP-B4) – nur Dokumentation von Site-to-Site-Tunneln (Plan B §2.2–2.4).
 *
 * - Transfernetze sind Prefixe mit `kind = 'network'`, `role = 'transfer'`, ohne Standort. Sie
 *   entstehen über `prefixService.allocate()` (Pool) bzw. `networkService.createNetwork()`
 *   (manuelle Vorgabe) – mit deren Rechte-, Sperr- und Überlappungsprüfung.
 * - Überschneidungen (direkt und transitiv, siehe `overlap.ts`) blockieren mit 409
 *   `vpn_overlap`; mit Begründung überschreibbar (betroffene Routen erhalten `nat = true`,
 *   Audit `vpn.overlap.overridden`).
 * - Rechte: `vpn.read` / `vpn.write`. Tunnel gehören zu beiden Standorten: Schreiben verlangt
 *   das Recht an Seite A **und** B, Lesen an einer der beiden. Pools sind standortlos (Schreiben
 *   nur mit globalem Scope). Kunden haben keines der Rechte ⇒ 403.
 * - Keine privaten Schlüssel, keine Konfig-Erzeugung.
 */
import 'server-only';
import { audit } from '../../audit';
import { requirePermission, can } from '../../authz/can';
import type { Actor } from '../../authz/types';
import { systemVisibility, visibilityFor } from '../../authz/visibility';
import type { Page } from '../../contracts/common';
import type { VpnRouteDirection, VpnRouteKind } from '../../contracts/enums';
import { networkSettingsInputSchema } from '../../contracts/networks';
import type { UsageDto } from '../../contracts/prefixes';
import type {
  CreateVpnPoolInput,
  CreateVpnTunnelInput,
  UpdateVpnPoolInput,
  UpdateVpnTunnelInput,
  VpnConflictDto,
  VpnEndpointInput,
  VpnPoolDto,
  VpnRouteInput,
  VpnService,
  VpnTunnelDto,
  VpnTunnelListQuery,
} from '../../contracts/vpn';
import { bufferToIp, ipToBuffer } from '../../db/binary';
import { mapDbError } from '../../db/errors';
import { type Tx, lockAddressSpace, withTx } from '../../db/tx';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  VersionConflictError,
} from '../../errors';
import { buildPage, decodeCursor } from '../../http/pagination';
import { logger as log } from '../../log';
import { findPrefix, findSite, readDb } from '../../repo/base';
import type { SiteRow, VpnTunnelRow } from '../../repo/rows';
import * as repo from '../../repo/vpn-repo';
import type { DbOrTx } from '../../db/client';
import { networkService } from '../network';
import { prefixService } from '../prefix';
import { containsAddress, formatPrefix, parseAddress, parsePrefix } from '@/lib/ip/core';
import type { IpFamily, IpPrefix } from '@/lib/ip/types';
import { z } from 'zod';
import {
  type RawConflict,
  type RoutedEntry,
  type TunnelEdge,
  findConflicts,
  newConflicts,
} from './overlap';
import { isAllowedAllocPrefixLen, tunnelAddresses } from './transfer';

/** Platzhalter-ID eines noch nicht gespeicherten Tunnels in der Konfliktprüfung. */
const CANDIDATE_ID = -1;

const GRAPH_VISIBILITY = () =>
  systemVisibility('VPN-Überschneidungsprüfung: braucht alle Tunnel und Standort-Prefixe');

// --- Rechte -----------------------------------------------------------------------------

/** Grobprüfung: Kunden und Akteure ohne VPN-Recht ⇒ 403 (bevor irgendetwas geladen wird). */
function requireVpn(actor: Actor, permission: 'vpn.read' | 'vpn.write'): void {
  if (actor.type !== 'staff') throw new ForbiddenError({ details: { permission } });
  requirePermission(actor, permission);
}

function requireTunnelWrite(actor: Actor, siteAId: number, siteBId: number): void {
  requirePermission(actor, 'vpn.write', { siteId: siteAId });
  requirePermission(actor, 'vpn.write', { siteId: siteBId });
}

function canReadTunnelSites(actor: Actor, siteAId: number, siteBId: number): boolean {
  return can(actor, 'vpn.read', { siteId: siteAId }) || can(actor, 'vpn.read', { siteId: siteBId });
}

// --- Hilfen -----------------------------------------------------------------------------

const iso = (date: Date) => date.toISOString();

const siteRef = (site: Pick<SiteRow, 'id' | 'code' | 'name'>) => ({
  id: site.id,
  code: site.code,
  name: site.name,
});

function validation(path: string, code: string): ValidationError {
  return new ValidationError([{ path, code, message: code }]);
}

function rangeOf(family: IpFamily, start: Buffer, end: Buffer) {
  return { family, start: bufferToIp(family, start), end: bufferToIp(family, end) };
}

async function siteMap(db: DbOrTx, ids: readonly number[]): Promise<Map<number, SiteRow>> {
  return new Map((await repo.sitesByIds(db, ids)).map((s) => [s.id, s]));
}

function sizeOf(family: IpFamily, prefixLen: number): bigint {
  return 1n << BigInt((family === 4 ? 32 : 128) - prefixLen);
}

function percent(used: bigint, total: bigint): number | null {
  if (total === 0n) return null;
  return Number((used * 1000n) / total) / 10;
}

// --- Überschneidungen -------------------------------------------------------------------

interface RouteDraft {
  direction: VpnRouteDirection;
  kind: VpnRouteKind;
  prefixId: number | null;
  cidr: string;
  family: IpFamily;
  start: bigint;
  end: bigint;
  metric: number | null;
  nat: boolean;
}

interface Graph {
  tunnels: TunnelEdge[];
  entries: RoutedEntry[];
}

async function loadGraph(db: DbOrTx): Promise<Graph> {
  const data = await repo.loadOverlapGraph(db, GRAPH_VISIBILITY());
  const sides = new Map(data.tunnels.map((t) => [t.id, t]));
  const entries: RoutedEntry[] = data.sitePrefixes.map((p) => ({
    siteId: p.siteId,
    ...rangeOf(p.family, p.start, p.end),
    cidr: p.cidr,
    prefixId: p.id,
    routeId: null,
    tunnelId: null,
    nat: false,
    source: 'site_prefix',
  }));
  for (const route of data.routes) {
    const tunnel = sides.get(route.tunnelId);
    if (!tunnel) continue;
    entries.push({
      siteId: route.direction === 'a_to_b' ? tunnel.siteAId : tunnel.siteBId,
      ...rangeOf(route.family, route.start, route.end),
      cidr: route.cidr,
      prefixId: route.prefixId,
      routeId: route.id,
      tunnelId: route.tunnelId,
      nat: route.nat,
      source: 'route',
    });
  }
  return { tunnels: data.tunnels, entries };
}

/** Graph mit einem Tunnel im Zielzustand (ersetzt den gespeicherten Stand). */
async function withCandidate(
  db: DbOrTx,
  graph: Graph,
  candidate: TunnelEdge,
  routes: readonly RouteDraft[],
): Promise<Graph> {
  const tunnels = [...graph.tunnels.filter((t) => t.id !== candidate.id), candidate];
  const entries = graph.entries.filter((e) => e.tunnelId !== candidate.id);
  // Standort-Prefixe der beteiligten Standorte, falls sie bisher in keinem Tunnel vorkamen.
  const known = new Set(graph.tunnels.flatMap((t) => [t.siteAId, t.siteBId]));
  const missing = [candidate.siteAId, candidate.siteBId].filter((s) => !known.has(s));
  for (const p of await repo.sitePrefixesOf(db, missing)) {
    entries.push({
      siteId: p.siteId,
      ...rangeOf(p.family, p.start, p.end),
      cidr: p.cidr,
      prefixId: p.id,
      routeId: null,
      tunnelId: null,
      nat: false,
      source: 'site_prefix',
    });
  }
  routes.forEach((route, index) => {
    entries.push({
      siteId: route.direction === 'a_to_b' ? candidate.siteAId : candidate.siteBId,
      family: route.family,
      start: route.start,
      end: route.end,
      cidr: route.cidr,
      prefixId: route.prefixId,
      // Index der Route im Zielzustand (negativ, damit sie nicht mit gespeicherten IDs kollidiert).
      routeId: -(index + 1),
      tunnelId: candidate.id,
      nat: route.nat,
      source: 'route',
    });
  });
  return { tunnels, entries };
}

async function conflictDtos(
  db: DbOrTx,
  conflicts: readonly RawConflict[],
): Promise<VpnConflictDto[]> {
  const sites = await siteMap(
    db,
    conflicts.flatMap((c) => [c.siteAId, c.siteBId]),
  );
  return conflicts.map((c) => ({
    kind: c.kind,
    tunnelIds: c.tunnelIds.filter((id) => id > 0),
    siteA: siteRef(sites.get(c.siteAId) ?? { id: c.siteAId, code: '?', name: '?' }),
    siteB: siteRef(sites.get(c.siteBId) ?? { id: c.siteBId, code: '?', name: '?' }),
    cidrA: c.a.cidr,
    cidrB: c.b.cidr,
    prefixAId: c.a.prefixId,
    prefixBId: c.b.prefixId,
    overridden: c.overridden,
  }));
}

/**
 * Prüft den Zielzustand eines Tunnels. Liefert die neuen, nicht überschriebenen Konflikte;
 * bei `override` werden die beteiligten Routen des Tunnels auf `nat = true` gesetzt.
 */
async function checkTunnelConflicts(
  db: DbOrTx,
  candidate: TunnelEdge,
  routes: RouteDraft[],
  override: boolean,
): Promise<{ blocking: RawConflict[]; overridden: RawConflict[] }> {
  const graph = await loadGraph(db);
  const before = findConflicts(graph.tunnels, graph.entries);
  const next = await withCandidate(db, graph, candidate, routes);
  const after = findConflicts(next.tunnels, next.entries);
  const fresh = newConflicts(before, after).filter((c) => !c.overridden);
  if (fresh.length === 0 || !override) return { blocking: fresh, overridden: [] };

  for (const conflict of fresh) {
    for (const entry of [conflict.a, conflict.b]) {
      if (entry.tunnelId === candidate.id && entry.routeId !== null && entry.routeId < 0) {
        routes[-entry.routeId - 1]!.nat = true;
      }
    }
  }
  return { blocking: [], overridden: fresh };
}

async function assertNoConflicts(
  db: DbOrTx,
  candidate: TunnelEdge,
  routes: RouteDraft[],
  override: { reason: string } | undefined,
): Promise<RawConflict[]> {
  const result = await checkTunnelConflicts(db, candidate, routes, Boolean(override));
  if (result.blocking.length) {
    throw new ConflictError('vpn_overlap', {
      details: { conflicts: await conflictDtos(db, result.blocking) },
    });
  }
  return result.overridden;
}

async function allConflicts(db: DbOrTx): Promise<RawConflict[]> {
  const graph = await loadGraph(db);
  return findConflicts(graph.tunnels, graph.entries);
}

// --- Eingaben auflösen ------------------------------------------------------------------

async function resolveRoutes(
  actor: Actor,
  routes: readonly VpnRouteInput[],
  siteAId: number,
  siteBId: number,
  previous: ReadonlyArray<{
    direction: string;
    kind: string;
    prefixId: number | null;
    cidr: string;
    nat: boolean;
  }>,
): Promise<RouteDraft[]> {
  const visibility = visibilityFor(actor);
  const drafts: RouteDraft[] = [];
  for (const [index, route] of routes.entries()) {
    let draft: RouteDraft;
    if (route.kind === 'site_prefix') {
      const prefix = await findPrefix(readDb(), visibility, route.prefixId!);
      if (!prefix) throw new NotFoundError('prefix', { details: { path: `routes.${index}` } });
      const expectedSite = route.direction === 'a_to_b' ? siteAId : siteBId;
      if (prefix.siteId !== expectedSite) {
        throw validation(`routes.${index}.prefixId`, 'route_prefix_site_mismatch');
      }
      draft = {
        direction: route.direction,
        kind: 'site_prefix',
        prefixId: prefix.id,
        cidr: prefix.cidr,
        ...rangeOf(prefix.family, prefix.start, prefix.end),
        metric: route.metric,
        nat: false,
      };
    } else {
      const prefix = parsePrefix(route.cidr!);
      draft = {
        direction: route.direction,
        kind: 'custom',
        prefixId: null,
        cidr: route.cidr!,
        family: prefix.family,
        start: prefix.start,
        end: prefix.end,
        metric: route.metric,
        nat: false,
      };
    }
    // Bereits akzeptierte Überschneidungen (NAT) bleiben bei unveränderter Route erhalten.
    draft.nat = previous.some(
      (p) =>
        p.nat &&
        p.direction === draft.direction &&
        p.kind === draft.kind &&
        p.cidr === draft.cidr &&
        p.prefixId === draft.prefixId,
    );
    drafts.push(draft);
  }
  return drafts;
}

async function validateEndpoints(
  endpoints: { a: VpnEndpointInput; b: VpnEndpointInput },
  siteAId: number,
  siteBId: number,
  transfer: IpPrefix | null,
): Promise<{ a: VpnEndpointInput; b: VpnEndpointInput }> {
  const defaults = transfer ? tunnelAddresses(transfer) : null;
  const result = { a: { ...endpoints.a }, b: { ...endpoints.b } };
  for (const side of ['a', 'b'] as const) {
    const endpoint = result[side];
    const siteId = side === 'a' ? siteAId : siteBId;
    if (endpoint.gatewayId !== null) {
      const gateway = await repo.findGatewaySite(readDb(), endpoint.gatewayId);
      if (!gateway || gateway.siteId !== siteId) {
        throw validation(`endpoints.${side}.gatewayId`, 'endpoint_gateway_site_mismatch');
      }
    }
    if (endpoint.tunnelIp === null && defaults) endpoint.tunnelIp = defaults[side];
    if (endpoint.tunnelIp !== null && transfer) {
      if (!containsAddress(transfer, parseAddress(endpoint.tunnelIp))) {
        throw validation(`endpoints.${side}.tunnelIp`, 'tunnel_ip_outside_transfer_network');
      }
    }
  }
  return result;
}

function transferNetworkInput(tunnelName: string) {
  return {
    name: `VPN ${tunnelName}`.slice(0, 100),
    description: `Transfernetz des VPN-Tunnels „${tunnelName}“`.slice(0, 500),
    siteId: null,
    status: 'active' as const,
    internalNote: null,
    settings: networkSettingsInputSchema.parse({}),
    role: 'transfer' as const,
  };
}

// --- DTOs -------------------------------------------------------------------------------

async function poolDtos(rows: readonly repo.PoolWithPrefix[]): Promise<VpnPoolDto[]> {
  const counts = await repo.poolChildCounts(
    readDb(),
    rows.map((r) => r.prefix.id),
  );
  return rows.map(({ pool, prefix }) => {
    let used = 0n;
    for (const c of counts) {
      if (c.parentId === prefix.id) used += BigInt(c.count) * sizeOf(prefix.family, c.prefixLen);
    }
    const total = sizeOf(prefix.family, prefix.prefixLen);
    const usage: UsageDto = {
      unit: 'children',
      used: used.toString(),
      total: total.toString(),
      percent: percent(used, total),
    };
    return {
      id: pool.id,
      name: pool.name,
      prefix: { id: prefix.id, cidr: prefix.cidr },
      family: pool.family,
      allocPrefixLen: pool.allocPrefixLen,
      isDefault: pool.isDefault,
      description: pool.description,
      usage,
      createdAt: iso(pool.createdAt),
      createdBy: pool.createdBy,
      updatedAt: iso(pool.updatedAt),
      updatedBy: pool.updatedBy,
    };
  });
}

async function tunnelDtos(
  rows: readonly VpnTunnelRow[],
  conflicts?: readonly RawConflict[],
): Promise<VpnTunnelDto[]> {
  if (rows.length === 0) return [];
  const db = readDb();
  // Gegenstelle, Pool und Transfernetz gehören zum sichtbaren Tunnel und werden ungefiltert
  // nach ID geladen (die Sichtbarkeit des Tunnels selbst ist vorher geprüft).
  const details = await repo.loadTunnelDetails(
    db,
    rows.map((r) => r.id),
  );
  const sites = await siteMap(
    db,
    rows.flatMap((r) => [r.siteAId, r.siteBId]),
  );
  const pools = new Map(
    (
      await repo.poolsByIds(
        db,
        rows.flatMap((r) => (r.transferPoolId ? [r.transferPoolId] : [])),
      )
    ).map((p) => [p.id, p]),
  );
  const transfers = new Map(
    (
      await repo.prefixesByIds(
        db,
        rows.flatMap((r) => (r.transferPrefixId ? [r.transferPrefixId] : [])),
      )
    ).map((p) => [p.id, p]),
  );
  const open = (conflicts ?? (await allConflicts(db))).filter((c) => !c.overridden);

  return rows.map((row) => {
    const detail = details.get(row.id) ?? { endpoints: [], routes: [] };
    const endpoint = (side: 'a' | 'b') => {
      const e = detail.endpoints.find((x) => x.side === side);
      const siteId = side === 'a' ? row.siteAId : row.siteBId;
      const site = sites.get(siteId);
      return {
        id: e?.id ?? 0,
        side,
        site: siteRef(site ?? { id: siteId, code: '?', name: '?' }),
        deviceName: e?.deviceName ?? null,
        gatewayId: e?.gatewayId ?? null,
        publicEndpoint: e?.publicEndpoint ?? null,
        port: e?.port ?? null,
        tunnelIp: e?.tunnelIp ?? null,
        publicKey: e?.publicKey ?? null,
        ikeId: e?.ikeId ?? null,
        asn: e?.asn ?? null,
        keepalive: e?.keepalive ?? null,
      };
    };
    const transfer = row.transferPrefixId ? transfers.get(row.transferPrefixId) : undefined;
    const pool = row.transferPoolId ? pools.get(row.transferPoolId) : undefined;
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      siteA: siteRef(sites.get(row.siteAId) ?? { id: row.siteAId, code: '?', name: '?' }),
      siteB: siteRef(sites.get(row.siteBId) ?? { id: row.siteBId, code: '?', name: '?' }),
      status: row.status,
      pool: pool ? { id: pool.id, name: pool.name } : null,
      transferPrefix: transfer ? { id: transfer.id, cidr: transfer.cidr } : null,
      routing: row.routing,
      transit: row.transit,
      mtu: row.mtu,
      secretLocation: row.secretLocation,
      notes: row.notes,
      endpoints: { a: endpoint('a'), b: endpoint('b') },
      routes: detail.routes.map(({ route, prefix }) => ({
        id: route.id,
        direction: route.direction,
        kind: route.kind,
        prefix: prefix ? { id: prefix.id, cidr: prefix.cidr } : null,
        cidr: route.kind === 'custom' ? (route.cidr ?? '') : (prefix?.cidr ?? ''),
        metric: route.metric,
        nat: route.nat,
      })),
      conflictCount: open.filter((c) => c.tunnelIds.includes(row.id)).length,
      version: row.version,
      createdAt: iso(row.createdAt),
      createdBy: row.createdBy,
      updatedAt: iso(row.updatedAt),
      updatedBy: row.updatedBy,
    };
  });
}

async function tunnelDto(row: VpnTunnelRow): Promise<VpnTunnelDto> {
  return (await tunnelDtos([row]))[0]!;
}

function tunnelSnapshot(
  row: Pick<
    VpnTunnelRow,
    | 'name'
    | 'type'
    | 'siteAId'
    | 'siteBId'
    | 'status'
    | 'routing'
    | 'transit'
    | 'mtu'
    | 'secretLocation'
    | 'notes'
  > & {
    transferPrefixId?: number | null;
    transferPoolId?: number | null;
  },
  endpoints: { a: VpnEndpointInput; b: VpnEndpointInput },
  routes: readonly RouteDraft[],
): Record<string, unknown> {
  return {
    name: row.name,
    type: row.type,
    siteAId: row.siteAId,
    siteBId: row.siteBId,
    status: row.status,
    routing: row.routing,
    transit: row.transit,
    mtu: row.mtu,
    secretLocation: row.secretLocation,
    notes: row.notes,
    transferPrefixId: row.transferPrefixId ?? null,
    transferPoolId: row.transferPoolId ?? null,
    endpoints,
    routes: routes.map((r) => ({
      direction: r.direction,
      kind: r.kind,
      cidr: r.cidr,
      prefixId: r.prefixId,
      metric: r.metric,
      nat: r.nat,
    })),
  };
}

function endpointRows(
  actor: Actor,
  endpoints: { a: VpnEndpointInput; b: VpnEndpointInput },
  siteAId: number,
  siteBId: number,
) {
  return (['a', 'b'] as const).map((side) => ({
    side,
    siteId: side === 'a' ? siteAId : siteBId,
    ...endpoints[side],
    createdBy: actor.userId || null,
    updatedBy: actor.userId || null,
  }));
}

function routeRows(actor: Actor, routes: readonly RouteDraft[]) {
  return routes.map((r) => ({
    direction: r.direction,
    kind: r.kind,
    prefixId: r.kind === 'site_prefix' ? r.prefixId : null,
    cidr: r.kind === 'custom' ? r.cidr : null,
    family: r.kind === 'custom' ? r.family : null,
    start: r.kind === 'custom' ? ipToBuffer(r.family, r.start) : null,
    end: r.kind === 'custom' ? ipToBuffer(r.family, r.end) : null,
    metric: r.metric,
    nat: r.nat,
    createdBy: actor.userId || null,
  }));
}

async function recordOverride(
  tx: Tx,
  actor: Actor,
  tunnelId: number,
  tunnelName: string,
  siteAId: number,
  conflicts: readonly RawConflict[],
  reason: string,
): Promise<void> {
  if (conflicts.length === 0) return;
  await audit.record(tx, actor, {
    action: 'vpn.overlap.overridden',
    entityType: 'vpn_tunnel',
    entityId: tunnelId,
    entityLabel: tunnelName,
    siteId: siteAId,
    reason,
    diff: {
      conflicts: conflicts.map((c) => ({
        kind: c.kind,
        siteAId: c.siteAId,
        siteBId: c.siteBId,
        cidrA: c.a.cidr,
        cidrB: c.b.cidr,
      })),
    },
  });
}

const rethrowDb = (error: unknown): never => {
  throw mapDbError(error) ?? error;
};

/** Transaktion für VPN-Strukturänderungen: Adressräume sperren (feste Reihenfolge 4 → 6). */
async function withVpnTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withTx(async (tx) => {
    await lockAddressSpace(tx, 4);
    await lockAddressSpace(tx, 6);
    return fn(tx);
  }).catch(rethrowDb);
}

const tunnelCursorSchema = z.object({ name: z.string(), id: z.number().int() });

// --- Service ----------------------------------------------------------------------------

export const vpnService: VpnService = {
  async listPools(actor) {
    requireVpn(actor, 'vpn.read');
    return poolDtos(await repo.listPools(readDb(), visibilityFor(actor)));
  },

  async createPool(actor, input: CreateVpnPoolInput) {
    requireVpn(actor, 'vpn.write');
    requirePermission(actor, 'vpn.write', { siteId: null });
    if ((input.prefixId === undefined) === (input.cidr === undefined)) {
      throw validation('prefixId', 'pool_prefix_or_cidr_required');
    }
    if (await repo.findPoolByName(readDb(), input.name)) {
      throw new ConflictError('duplicate', { details: { field: 'name' } });
    }

    let container: { id: number; family: IpFamily; prefixLen: number; cidr: string };
    let createdContainer = false;
    if (input.prefixId !== undefined) {
      const prefix = await findPrefix(readDb(), visibilityFor(actor), input.prefixId);
      if (!prefix) throw new NotFoundError('prefix');
      if (prefix.kind !== 'container') throw validation('prefixId', 'pool_prefix_not_container');
      if (prefix.siteId !== null) throw validation('prefixId', 'pool_prefix_has_site');
      if (await repo.findPoolByPrefix(readDb(), prefix.id)) {
        throw new ConflictError('duplicate', { details: { field: 'prefixId' } });
      }
      container = prefix;
    } else {
      const family = parsePrefix(input.cidr!).family;
      const prefixLen = parsePrefix(input.cidr!).prefixLen;
      if (
        !isAllowedAllocPrefixLen(family, input.allocPrefixLen) ||
        input.allocPrefixLen <= prefixLen
      ) {
        throw validation('allocPrefixLen', 'invalid_alloc_prefix_len');
      }
      const created = await prefixService.createContainer(actor, {
        cidr: input.cidr!,
        name: input.name,
        description: input.description ?? undefined,
        siteId: null,
        status: 'active',
      });
      container = created;
      createdContainer = true;
    }
    if (
      !isAllowedAllocPrefixLen(container.family, input.allocPrefixLen) ||
      input.allocPrefixLen <= container.prefixLen
    ) {
      throw validation('allocPrefixLen', 'invalid_alloc_prefix_len');
    }

    const id = await withVpnTx(async (tx) => {
      const poolId = await repo.insertPool(tx, {
        name: input.name,
        prefixId: container.id,
        family: container.family,
        allocPrefixLen: input.allocPrefixLen,
        isDefault: input.isDefault,
        description: input.description,
        createdBy: actor.userId || null,
        updatedBy: actor.userId || null,
      });
      if (input.isDefault) await repo.clearDefaultPool(tx, container.family, poolId);
      await audit.record(tx, actor, {
        action: 'vpn.pool.create',
        entityType: 'vpn_pool',
        entityId: poolId,
        entityLabel: `${input.name} (${container.cidr})`,
        diff: audit.snapshot('created', {
          name: input.name,
          prefixId: container.id,
          cidr: container.cidr,
          allocPrefixLen: input.allocPrefixLen,
          isDefault: input.isDefault,
          description: input.description,
          createdContainer,
        }),
      });
      return poolId;
    });
    const row = await repo.findPool(readDb(), visibilityFor(actor), id);
    return (await poolDtos([row!]))[0]!;
  },

  async updatePool(actor, id, input: UpdateVpnPoolInput) {
    requireVpn(actor, 'vpn.write');
    const existing = await repo.findPool(readDb(), visibilityFor(actor), id);
    if (!existing) throw new NotFoundError('vpn_pool');
    requirePermission(actor, 'vpn.write', { siteId: null });
    const { pool, prefix } = existing;
    if (input.allocPrefixLen !== undefined) {
      if (
        !isAllowedAllocPrefixLen(pool.family, input.allocPrefixLen) ||
        input.allocPrefixLen <= prefix.prefixLen
      ) {
        throw validation('allocPrefixLen', 'invalid_alloc_prefix_len');
      }
    }
    if (input.name !== undefined && (await repo.findPoolByName(readDb(), input.name, id))) {
      throw new ConflictError('duplicate', { details: { field: 'name' } });
    }
    const values = {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.allocPrefixLen !== undefined && { allocPrefixLen: input.allocPrefixLen }),
      ...(input.isDefault !== undefined && { isDefault: input.isDefault }),
      ...(input.description !== undefined && { description: input.description }),
    };
    await withVpnTx(async (tx) => {
      const locked = await repo.lockPool(tx, id);
      if (!locked) throw new NotFoundError('vpn_pool');
      await repo.updatePool(tx, id, { ...values, updatedBy: actor.userId || null });
      if (input.isDefault) await repo.clearDefaultPool(tx, pool.family, id);
      const diff = audit.diff(
        {
          name: locked.name,
          allocPrefixLen: locked.allocPrefixLen,
          isDefault: locked.isDefault,
          description: locked.description,
        },
        values,
      );
      if (diff) {
        await audit.record(tx, actor, {
          action: 'vpn.pool.update',
          entityType: 'vpn_pool',
          entityId: id,
          entityLabel: `${values.name ?? locked.name} (${prefix.cidr})`,
          diff,
        });
      }
    });
    const row = await repo.findPool(readDb(), visibilityFor(actor), id);
    return (await poolDtos([row!]))[0]!;
  },

  async deletePool(actor, id) {
    requireVpn(actor, 'vpn.write');
    const existing = await repo.findPool(readDb(), visibilityFor(actor), id);
    if (!existing) throw new NotFoundError('vpn_pool');
    requirePermission(actor, 'vpn.write', { siteId: null });
    await withVpnTx(async (tx) => {
      const locked = await repo.lockPool(tx, id);
      if (!locked) throw new NotFoundError('vpn_pool');
      const inUse = await repo.countTunnelsUsingPool(tx, id);
      if (inUse > 0) {
        throw new ConflictError('conflict', {
          detail: 'Der Pool wird noch von Tunneln verwendet.',
          details: { reason: 'pool_in_use', tunnelCount: inUse },
        });
      }
      await repo.deletePool(tx, id);
      // Der Container bleibt im IP-Baum erhalten.
      await audit.record(tx, actor, {
        action: 'vpn.pool.delete',
        entityType: 'vpn_pool',
        entityId: id,
        entityLabel: `${locked.name} (${existing.prefix.cidr})`,
        diff: audit.snapshot('snapshot', {
          name: locked.name,
          prefixId: locked.prefixId,
          cidr: existing.prefix.cidr,
          allocPrefixLen: locked.allocPrefixLen,
          isDefault: locked.isDefault,
          description: locked.description,
        }),
      });
    });
  },

  async listTunnels(actor, query: VpnTunnelListQuery): Promise<Page<VpnTunnelDto>> {
    requireVpn(actor, 'vpn.read');
    const after = decodeCursor(query.cursor, tunnelCursorSchema);
    const rows = await repo.listTunnels(readDb(), visibilityFor(actor), {
      siteId: query.siteId,
      status: query.status,
      q: query.q,
      after,
      limit: query.limit,
    });
    const page = buildPage(
      rows,
      query.limit,
      (r) => r,
      (r) => ({ name: r.name, id: r.id }),
    );
    return { items: await tunnelDtos(page.items), nextCursor: page.nextCursor };
  },

  async getTunnel(actor, id) {
    requireVpn(actor, 'vpn.read');
    const row = await repo.findTunnel(readDb(), visibilityFor(actor), id);
    if (!row || !canReadTunnelSites(actor, row.siteAId, row.siteBId)) {
      throw new NotFoundError('vpn_tunnel');
    }
    return tunnelDto(row);
  },

  async createTunnel(actor, input: CreateVpnTunnelInput) {
    requireVpn(actor, 'vpn.write');
    const visibility = visibilityFor(actor);
    if (input.siteAId === input.siteBId) throw validation('siteBId', 'vpn_same_site');
    const siteA = await findSite(readDb(), visibility, input.siteAId);
    const siteB = await findSite(readDb(), visibility, input.siteBId);
    if (!siteA) throw new NotFoundError('site', { details: { path: 'siteAId' } });
    if (!siteB) throw new NotFoundError('site', { details: { path: 'siteBId' } });
    requireTunnelWrite(actor, siteA.id, siteB.id);
    if (await repo.findTunnelByName(readDb(), input.name)) {
      throw new ConflictError('duplicate', { details: { field: 'name' } });
    }

    const routes = await resolveRoutes(actor, input.routes, siteA.id, siteB.id, []);
    const candidate: TunnelEdge = {
      id: CANDIDATE_ID,
      siteAId: siteA.id,
      siteBId: siteB.id,
      transit: input.transit,
      status: input.status,
    };
    // Vorprüfung ohne Sperre – erspart ein unnötiges Transfernetz.
    await assertNoConflicts(
      readDb(),
      candidate,
      routes.map((r) => ({ ...r })),
      input.overrideConflicts,
    );

    // Transfernetz (eigene Transaktion des Prefix- bzw. Netz-Service).
    let transfer: { id: number; cidr: string; version: number } | null = null;
    let poolId: number | null = null;
    const transferInput = input.transferNetwork;
    if (transferInput.mode === 'auto') {
      const pool = transferInput.poolId
        ? await repo.findPool(readDb(), visibility, transferInput.poolId)
        : await repo.findDefaultPool(readDb(), visibility, transferInput.family);
      if (!pool) {
        if (transferInput.poolId) throw new NotFoundError('vpn_pool');
        throw validation('transferNetwork.poolId', 'vpn_pool_required');
      }
      poolId = pool.pool.id;
      const network = await prefixService.allocate(actor, pool.prefix.id, {
        prefixLen: pool.pool.allocPrefixLen,
        strategy: 'first_fit',
        network: transferNetworkInput(input.name),
      });
      transfer = {
        id: network.prefix.id,
        cidr: network.prefix.cidr,
        version: network.prefix.version,
      };
    } else if (transferInput.mode === 'manual') {
      const network = await networkService.createNetwork(actor, {
        cidr: transferInput.cidr,
        ...transferNetworkInput(input.name),
      });
      transfer = {
        id: network.prefix.id,
        cidr: network.prefix.cidr,
        version: network.prefix.version,
      };
    }

    try {
      const endpoints = await validateEndpoints(
        input.endpoints,
        siteA.id,
        siteB.id,
        transfer ? parsePrefix(transfer.cidr) : null,
      );
      const id = await withVpnTx(async (tx) => {
        // Unter Sperre erneut prüfen (parallele Tunnel/Prefixe).
        const overridden = await assertNoConflicts(tx, candidate, routes, input.overrideConflicts);
        const tunnelId = await repo.insertTunnel(tx, {
          name: input.name,
          type: input.type,
          siteAId: siteA.id,
          siteBId: siteB.id,
          status: input.status,
          transferPoolId: poolId,
          transferPrefixId: transfer?.id ?? null,
          routing: input.routing,
          transit: input.transit,
          mtu: input.mtu,
          secretLocation: input.secretLocation,
          notes: input.notes,
          createdBy: actor.userId || null,
          updatedBy: actor.userId || null,
        });
        await repo.replaceEndpoints(
          tx,
          tunnelId,
          endpointRows(actor, endpoints, siteA.id, siteB.id),
        );
        await repo.replaceRoutes(tx, tunnelId, routeRows(actor, routes));
        await audit.record(tx, actor, {
          action: 'vpn.tunnel.create',
          entityType: 'vpn_tunnel',
          entityId: tunnelId,
          entityLabel: input.name,
          siteId: siteA.id,
          diff: audit.snapshot(
            'created',
            tunnelSnapshot(
              {
                ...input,
                siteAId: siteA.id,
                siteBId: siteB.id,
                transferPrefixId: transfer?.id ?? null,
                transferPoolId: poolId,
              },
              endpoints,
              routes,
            ),
          ),
        });
        await recordOverride(
          tx,
          actor,
          tunnelId,
          input.name,
          siteA.id,
          overridden,
          input.overrideConflicts?.reason ?? '',
        );
        return tunnelId;
      });
      const row = await repo.findTunnel(readDb(), visibility, id);
      return tunnelDto(row!);
    } catch (error) {
      if (transfer) {
        // Kompensation: Das Transfernetz wurde in eigener Transaktion angelegt.
        await prefixService
          .remove(actor, transfer.id, { version: transfer.version })
          .catch((e) =>
            log.warn(
              { err: e, prefixId: transfer.id },
              'VPN: Transfernetz nach fehlgeschlagenem Anlegen nicht freigegeben',
            ),
          );
      }
      throw error;
    }
  },

  async updateTunnel(actor, id, input: UpdateVpnTunnelInput) {
    requireVpn(actor, 'vpn.write');
    const visibility = visibilityFor(actor);
    const existing = await repo.findTunnel(readDb(), visibility, id);
    if (!existing || !canReadTunnelSites(actor, existing.siteAId, existing.siteBId)) {
      throw new NotFoundError('vpn_tunnel');
    }
    requireTunnelWrite(actor, existing.siteAId, existing.siteBId);
    if (existing.version !== input.version) throw new VersionConflictError();
    if (input.name !== existing.name && (await repo.findTunnelByName(readDb(), input.name, id))) {
      throw new ConflictError('duplicate', { details: { field: 'name' } });
    }

    const previous = (await repo.loadTunnelDetails(readDb(), [id])).get(id)!;
    const previousRoutes = previous.routes.map(({ route, prefix }) => ({
      direction: route.direction,
      kind: route.kind,
      prefixId: route.prefixId,
      cidr: route.kind === 'custom' ? (route.cidr ?? '') : (prefix?.cidr ?? ''),
      nat: route.nat,
    }));
    const routes = await resolveRoutes(
      actor,
      input.routes,
      existing.siteAId,
      existing.siteBId,
      previousRoutes,
    );
    const transferRow = existing.transferPrefixId
      ? (await repo.prefixesByIds(readDb(), [existing.transferPrefixId]))[0]
      : undefined;
    const transfer: IpPrefix | null =
      transferRow && !transferRow.deletedAt ? parsePrefix(transferRow.cidr) : null;
    const endpoints = await validateEndpoints(
      input.endpoints,
      existing.siteAId,
      existing.siteBId,
      transfer,
    );
    const candidate: TunnelEdge = {
      id,
      siteAId: existing.siteAId,
      siteBId: existing.siteBId,
      transit: input.transit,
      status: input.status,
    };

    await withVpnTx(async (tx) => {
      const locked = await repo.lockTunnel(tx, id);
      if (!locked) throw new NotFoundError('vpn_tunnel');
      if (locked.version !== input.version) throw new VersionConflictError();
      const overridden = await assertNoConflicts(tx, candidate, routes, input.overrideConflicts);
      const updated = await repo.updateTunnel(tx, id, input.version, {
        name: input.name,
        type: input.type,
        status: input.status,
        routing: input.routing,
        transit: input.transit,
        mtu: input.mtu,
        secretLocation: input.secretLocation,
        notes: input.notes,
        updatedBy: actor.userId || null,
      });
      if (!updated) throw new VersionConflictError();
      await repo.replaceEndpoints(
        tx,
        id,
        endpointRows(actor, endpoints, locked.siteAId, locked.siteBId),
      );
      await repo.replaceRoutes(tx, id, routeRows(actor, routes));

      const beforeEndpoint = (side: 'a' | 'b') => {
        const e = previous.endpoints.find((x) => x.side === side);
        return {
          deviceName: e?.deviceName ?? null,
          gatewayId: e?.gatewayId ?? null,
          publicEndpoint: e?.publicEndpoint ?? null,
          port: e?.port ?? null,
          tunnelIp: e?.tunnelIp ?? null,
          publicKey: e?.publicKey ?? null,
          ikeId: e?.ikeId ?? null,
          asn: e?.asn ?? null,
          keepalive: e?.keepalive ?? null,
        };
      };
      const before = tunnelSnapshot(
        locked,
        { a: beforeEndpoint('a'), b: beforeEndpoint('b') },
        previous.routes.map(({ route }, i) => ({
          direction: route.direction,
          kind: route.kind,
          prefixId: route.prefixId,
          cidr: previousRoutes[i]!.cidr,
          family: 4,
          start: 0n,
          end: 0n,
          metric: route.metric,
          nat: route.nat,
        })),
      );
      const after = tunnelSnapshot({ ...locked, ...input }, endpoints, routes);
      const diff = audit.diff(before, after);
      if (diff) {
        await audit.record(tx, actor, {
          action: 'vpn.tunnel.update',
          entityType: 'vpn_tunnel',
          entityId: id,
          entityLabel: input.name,
          siteId: locked.siteAId,
          diff,
        });
      }
      await recordOverride(
        tx,
        actor,
        id,
        input.name,
        locked.siteAId,
        overridden,
        input.overrideConflicts?.reason ?? '',
      );
    });
    const row = await repo.findTunnel(readDb(), visibility, id);
    return tunnelDto(row!);
  },

  async deleteTunnel(actor, id, input) {
    requireVpn(actor, 'vpn.write');
    const visibility = visibilityFor(actor);
    const existing = await repo.findTunnel(readDb(), visibility, id);
    if (!existing || !canReadTunnelSites(actor, existing.siteAId, existing.siteBId)) {
      throw new NotFoundError('vpn_tunnel');
    }
    requireTunnelWrite(actor, existing.siteAId, existing.siteBId);
    if (existing.version !== input.version) throw new VersionConflictError();
    if (existing.status !== 'decommissioned') {
      throw new ConflictError('conflict', {
        detail: 'Nur stillgelegte Tunnel (decommissioned) können gelöscht werden.',
        details: { reason: 'tunnel_not_decommissioned' },
      });
    }

    // Transfernetz freigeben (Prefix-Service, eigene Transaktion). Scheitert das, bleibt der
    // Tunnel unverändert bestehen.
    if (existing.transferPrefixId) {
      const transfer = await findPrefix(readDb(), visibility, existing.transferPrefixId);
      if (transfer) await prefixService.remove(actor, transfer.id, { version: transfer.version });
    }

    const details = (await repo.loadTunnelDetails(readDb(), [id])).get(id)!;
    await withVpnTx(async (tx) => {
      const locked = await repo.lockTunnel(tx, id);
      if (!locked) throw new NotFoundError('vpn_tunnel');
      if (locked.version !== input.version) throw new VersionConflictError();
      await repo.deleteTunnel(tx, id);
      await audit.record(tx, actor, {
        action: 'vpn.tunnel.delete',
        entityType: 'vpn_tunnel',
        entityId: id,
        entityLabel: locked.name,
        siteId: locked.siteAId,
        diff: audit.snapshot('snapshot', {
          name: locked.name,
          type: locked.type,
          siteAId: locked.siteAId,
          siteBId: locked.siteBId,
          status: locked.status,
          transferPrefixId: locked.transferPrefixId,
          transferPoolId: locked.transferPoolId,
          endpoints: details.endpoints.map((e) => ({
            side: e.side,
            deviceName: e.deviceName,
            publicEndpoint: e.publicEndpoint,
            tunnelIp: e.tunnelIp,
          })),
          routes: details.routes.map(({ route, prefix }) => ({
            direction: route.direction,
            kind: route.kind,
            cidr: route.cidr ?? prefix?.cidr ?? null,
            nat: route.nat,
          })),
        }),
      });
    });
  },

  async listConflicts(actor) {
    requireVpn(actor, 'vpn.read');
    const conflicts = (await allConflicts(readDb())).filter((c) =>
      canReadTunnelSites(actor, c.siteAId, c.siteBId),
    );
    return conflictDtos(readDb(), conflicts);
  },

  async checkPrefixConflicts(actor, siteId, cidr) {
    requireVpn(actor, 'vpn.read');
    requirePermission(actor, 'vpn.read', { siteId });
    const prefix = parsePrefix(cidr);
    const graph = await loadGraph(readDb());
    const before = findConflicts(graph.tunnels, graph.entries);
    const after = findConflicts(graph.tunnels, [
      ...graph.entries,
      {
        siteId,
        family: prefix.family,
        start: prefix.start,
        end: prefix.end,
        cidr: formatPrefix(prefix),
        prefixId: null,
        routeId: null,
        tunnelId: null,
        nat: false,
        source: 'site_prefix',
      },
    ]);
    const fresh = newConflicts(before, after).filter((c) =>
      canReadTunnelSites(actor, c.siteAId, c.siteBId),
    );
    return conflictDtos(readDb(), fresh);
  },

  async listForSite(actor, siteId) {
    requireVpn(actor, 'vpn.read');
    const visibility = visibilityFor(actor);
    const site = await findSite(readDb(), visibility, siteId);
    if (!site) throw new NotFoundError('site');
    requirePermission(actor, 'vpn.read', { siteId: site.id });
    return tunnelDtos(await repo.listTunnelsForSite(readDb(), visibility, site.id));
  },
};
