/**
 * Überschneidungserkennung für VPN-Tunnel (Plan B §2.4) – reine Logik ohne DB.
 *
 * Modell:
 * - Jeder Standort „routet“ eine Menge von Bereichen: seine Prefixe (auf die maximalen Blöcke
 *   reduziert) und die Custom-Routen, die an diesem Standort liegen (Richtung `a_to_b` ⇒ Seite A,
 *   `b_to_a` ⇒ Seite B) – aus allen relevanten Tunneln.
 * - **Direkt:** Zwei Standorte, die ein relevanter Tunnel verbindet, müssen disjunkt routen.
 * - **Transitiv:** Standorte = Knoten, relevante Tunnel mit `transit = true` = Kanten.
 *   Innerhalb einer Zusammenhangskomponente müssen alle Standorte paarweise disjunkt routen.
 * - Eine Überschneidung gilt als überschrieben (`overridden`), wenn eine beteiligte Route
 *   `nat = true` trägt.
 *
 * Relevant sind Tunnel im Status `planned` oder `active` (siehe {@link isRelevantStatus}).
 */
import type { VpnTunnelStatus } from '@/server/contracts/enums';
import type { IpFamily } from '@/lib/ip/types';

export interface RoutedEntry {
  siteId: number;
  family: IpFamily;
  start: bigint;
  end: bigint;
  cidr: string;
  /** Prefix-ID bei Standort-Prefixen und `site_prefix`-Routen. */
  prefixId: number | null;
  /** Route-ID bei Routen (`null` bei Standort-Prefixen und Kandidaten). */
  routeId: number | null;
  /** Tunnel der Route. */
  tunnelId: number | null;
  /** Route mit bewusst akzeptierter Überschneidung. */
  nat: boolean;
  /** Herkunft: Standort-Prefix oder Route eines Tunnels. */
  source: 'site_prefix' | 'route';
}

export interface TunnelEdge {
  id: number;
  siteAId: number;
  siteBId: number;
  transit: boolean;
  status: VpnTunnelStatus;
}

export interface RawConflict {
  kind: 'direct' | 'transitive';
  /** Direkt: die verbindenden Tunnel; transitiv: Tunnel auf einem Pfad zwischen den Standorten. */
  tunnelIds: number[];
  siteAId: number;
  siteBId: number;
  a: RoutedEntry;
  b: RoutedEntry;
  overridden: boolean;
}

/** Tunnel in diesen Status zählen für die Prüfung (geplante Tunnel werden früh geprüft). */
export function isRelevantStatus(status: VpnTunnelStatus): boolean {
  return status === 'planned' || status === 'active';
}

const cmpBig = (x: bigint, y: bigint) => (x < y ? -1 : x > y ? 1 : 0);

function sortEntries(entries: RoutedEntry[]): RoutedEntry[] {
  return [...entries].sort(
    (x, y) => x.family - y.family || cmpBig(x.start, y.start) || cmpBig(y.end, x.end),
  );
}

/**
 * Reduziert Standort-Prefixe auf die maximalen Blöcke (verschachtelte Kinder entfallen);
 * Routen bleiben vollständig erhalten.
 */
export function reduceSitePrefixes(entries: readonly RoutedEntry[]): RoutedEntry[] {
  const prefixes = sortEntries(entries.filter((e) => e.source === 'site_prefix'));
  const result: RoutedEntry[] = [];
  let last: RoutedEntry | undefined;
  for (const entry of prefixes) {
    if (last && last.family === entry.family && entry.start >= last.start && entry.end <= last.end)
      continue;
    result.push(entry);
    last = entry;
  }
  return [...result, ...entries.filter((e) => e.source === 'route')];
}

/** Überlappende Paare zweier Mengen (sortiert nach Start, mit frühem Abbruch). */
function overlappingPairs(
  left: readonly RoutedEntry[],
  right: readonly RoutedEntry[],
): Array<[RoutedEntry, RoutedEntry]> {
  const pairs: Array<[RoutedEntry, RoutedEntry]> = [];
  for (const x of left) {
    for (const y of right) {
      if (y.family < x.family) continue;
      if (y.family > x.family || y.start > x.end) break;
      if (y.end >= x.start) pairs.push([x, y]);
    }
  }
  return pairs;
}

/** Zusammenhangskomponenten über Transit-Kanten: Standort → Komponenten-ID. */
function transitComponents(edges: readonly TunnelEdge[]): Map<number, number> {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let node = x;
    while (parent.get(node) !== root) {
      const next = parent.get(node)!;
      parent.set(node, root);
      node = next;
    }
    return root;
  };
  for (const edge of edges) {
    for (const site of [edge.siteAId, edge.siteBId]) if (!parent.has(site)) parent.set(site, site);
    if (!edge.transit) continue;
    const ra = find(edge.siteAId);
    const rb = find(edge.siteBId);
    if (ra !== rb) parent.set(ra, rb);
  }
  const result = new Map<number, number>();
  for (const site of parent.keys()) result.set(site, find(site));
  return result;
}

/** Tunnel-IDs eines kürzesten Pfads über Transit-Kanten (BFS). */
function transitPath(edges: readonly TunnelEdge[], from: number, to: number): number[] {
  const adjacency = new Map<number, Array<{ site: number; tunnelId: number }>>();
  for (const edge of edges) {
    if (!edge.transit) continue;
    for (const [x, y] of [
      [edge.siteAId, edge.siteBId],
      [edge.siteBId, edge.siteAId],
    ] as const) {
      const list = adjacency.get(x) ?? [];
      list.push({ site: y, tunnelId: edge.id });
      adjacency.set(x, list);
    }
  }
  const previous = new Map<number, { site: number; tunnelId: number }>();
  const queue = [from];
  const seen = new Set([from]);
  while (queue.length) {
    const site = queue.shift()!;
    if (site === to) break;
    for (const next of adjacency.get(site) ?? []) {
      if (seen.has(next.site)) continue;
      seen.add(next.site);
      previous.set(next.site, { site, tunnelId: next.tunnelId });
      queue.push(next.site);
    }
  }
  const path: number[] = [];
  for (let node = to; node !== from;) {
    const step = previous.get(node);
    if (!step) return [];
    path.unshift(step.tunnelId);
    node = step.site;
  }
  return path;
}

const pairKey = (x: number, y: number) => (x < y ? `${x}:${y}` : `${y}:${x}`);

/**
 * Alle Überschneidungen zwischen verbundenen Standorten.
 *
 * @param tunnels   alle Tunnel (irrelevante Status werden ignoriert)
 * @param entries   geroutete Bereiche je Standort (Standort-Prefixe und Routen)
 */
export function findConflicts(
  tunnels: readonly TunnelEdge[],
  entries: readonly RoutedEntry[],
): RawConflict[] {
  const edges = tunnels.filter((t) => isRelevantStatus(t.status) && t.siteAId !== t.siteBId);
  if (edges.length === 0) return [];

  // Routen irrelevanter Tunnel zählen nicht.
  const relevantTunnelIds = new Set(edges.map((e) => e.id));
  const bySite = new Map<number, RoutedEntry[]>();
  for (const entry of entries) {
    if (
      entry.source === 'route' &&
      (entry.tunnelId === null || !relevantTunnelIds.has(entry.tunnelId))
    )
      continue;
    const list = bySite.get(entry.siteId) ?? [];
    list.push(entry);
    bySite.set(entry.siteId, list);
  }
  for (const [site, list] of bySite) bySite.set(site, sortEntries(reduceSitePrefixes(list)));

  // Verbundene Standortpaare: direkt über Tunnel, transitiv über Komponenten.
  const direct = new Map<string, { x: number; y: number; tunnelIds: number[] }>();
  for (const edge of edges) {
    const key = pairKey(edge.siteAId, edge.siteBId);
    const pair = direct.get(key) ?? {
      x: Math.min(edge.siteAId, edge.siteBId),
      y: Math.max(edge.siteAId, edge.siteBId),
      tunnelIds: [],
    };
    pair.tunnelIds.push(edge.id);
    direct.set(key, pair);
  }

  const components = transitComponents(edges);
  const members = new Map<number, number[]>();
  for (const [site, component] of components) {
    const list = members.get(component) ?? [];
    list.push(site);
    members.set(component, list);
  }

  const pairs: Array<{ x: number; y: number; kind: RawConflict['kind']; tunnelIds: number[] }> = [
    ...direct.values(),
  ].map((p) => ({ ...p, kind: 'direct' as const }));
  for (const sites of members.values()) {
    const sorted = [...sites].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const x = sorted[i]!;
        const y = sorted[j]!;
        if (direct.has(pairKey(x, y))) continue;
        pairs.push({ x, y, kind: 'transitive', tunnelIds: transitPath(edges, x, y) });
      }
    }
  }

  const conflicts: RawConflict[] = [];
  for (const pair of pairs) {
    const left = bySite.get(pair.x) ?? [];
    const right = bySite.get(pair.y) ?? [];
    for (const [a, b] of overlappingPairs(left, right)) {
      conflicts.push({
        kind: pair.kind,
        tunnelIds: [...pair.tunnelIds].sort((m, n) => m - n),
        siteAId: pair.x,
        siteBId: pair.y,
        a,
        b,
        overridden: a.nat || b.nat,
      });
    }
  }
  return conflicts.sort(
    (p, q) =>
      p.siteAId - q.siteAId ||
      p.siteBId - q.siteBId ||
      p.a.family - q.a.family ||
      cmpBig(p.a.start, q.a.start) ||
      cmpBig(p.b.start, q.b.start),
  );
}

/** Schlüssel einer Überschneidung unabhängig von Tunnelpfad und Routen-ID. */
export function conflictKey(conflict: RawConflict): string {
  return `${conflict.siteAId}|${conflict.siteBId}|${conflict.a.cidr}|${conflict.b.cidr}`;
}

/** Überschneidungen, die in `after` neu hinzukommen (gegenüber `before`). */
export function newConflicts(before: readonly RawConflict[], after: readonly RawConflict[]) {
  const known = new Set(before.map(conflictKey));
  return after.filter((c) => !known.has(conflictKey(c)));
}
