/**
 * Prefix-Repo (AP-07): Hierarchie aus Containern und Netzen.
 *
 * Zwei Gruppen von Funktionen:
 * - **Lesen für Akteure** – verlangt ein `Visibility`-Objekt und bindet `prefixVisibility()` ein.
 * - **Struktur** – nur mit `Tx` aufrufbar und bewusst ungefiltert: Überlappung, Elternsuche,
 *   Umhängen und Belegung müssen alle Prefixe berücksichtigen, auch solche, die der Akteur
 *   nicht sieht. Der Service ruft sie erst nach `lockAddressSpace()` und Rechteprüfung auf.
 *
 * Abfragen laufen über die Indizes `prefixes_range_live_uq (family, ip_start, prefix_len, live)`,
 * `prefixes_range_idx (family, ip_start, ip_end)` und `prefixes_parent_idx (parent_id)`
 * (Auslegung: einige 10 000 Prefixe, A §6).
 */
import 'server-only';
import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import type { Visibility } from '../authz/visibility';
import type { PrefixKind, PrefixRole, PrefixStatus } from '../contracts/enums';
import type { DbOrTx, Tx } from '../db/client';
import {
  auditLog,
  customers,
  dhcpRanges,
  ipAddresses,
  networkDnsServers,
  networkGateways,
  networkSettings,
  prefixes,
  sites,
  vlans,
} from '../db/schema';
import type {
  DhcpRangeRow,
  NetworkGatewayRow,
  NetworkSettingsRow,
  NewPrefixRow,
  PrefixRow,
} from './rows';
import { prefixVisibility } from './visibility-filters';

// --- Typen ------------------------------------------------------------------------------

/** Prefixzeile mit den Bezeichnungen, die die DTOs brauchen. */
export interface PrefixRecord {
  row: PrefixRow;
  site: { id: number; code: string; name: string } | null;
  customerName: string | null;
  effectiveCustomerName: string | null;
  /** `effective_customer_id` des Elternprefix – entscheidet in der Kundensicht, ob er sichtbar ist. */
  parentEffectiveCustomerId: number | null;
}

/** Punkt des Kandidatenverfahrens (A §1.3): ein möglicher Block `(start, prefix_len)`. */
export interface RangePoint {
  start: Buffer;
  prefixLen: number;
}

export interface BlockRange {
  family: 4 | 6;
  start: Buffer;
  end: Buffer;
  prefixLen: number;
}

export interface PrefixListFilter {
  /** `true` = Papierkorb (nur soft-gelöschte), sonst nur aktive. */
  deleted?: boolean;
  family?: 4 | 6;
  siteId?: number;
  parentId?: number | 'root';
  kind?: PrefixKind;
  role?: PrefixRole;
  status?: PrefixStatus;
  customerId?: number;
  q?: string;
  /** Prefixe, die eine Adresse enthalten: Kandidatenblöcke der Adresse. */
  containing?: { family: 4 | 6; points: readonly RangePoint[] };
  /** Prefixe innerhalb eines Blocks (der Block selbst eingeschlossen). */
  within?: BlockRange;
}

/** Keyset-Cursor: Sortierung `(family, ip_start, prefix_len, id)`. */
export interface PrefixCursor {
  f: number;
  /** `ip_start` als Hex. */
  s: string;
  l: number;
  i: number;
}

// --- Lesen für Akteure ------------------------------------------------------------------

const directCustomer = alias(customers, 'c_direct');
const effectiveCustomer = alias(customers, 'c_eff');
const parentPrefix = alias(prefixes, 'pp');

const recordSelection = {
  row: prefixes,
  siteId: sites.id,
  siteCode: sites.code,
  siteName: sites.name,
  customerName: directCustomer.name,
  effectiveCustomerName: effectiveCustomer.name,
  parentEffectiveCustomerId: parentPrefix.effectiveCustomerId,
};

function recordQuery(db: DbOrTx) {
  return db
    .select(recordSelection)
    .from(prefixes)
    .leftJoin(sites, eq(sites.id, prefixes.siteId))
    .leftJoin(directCustomer, eq(directCustomer.id, prefixes.customerId))
    .leftJoin(effectiveCustomer, eq(effectiveCustomer.id, prefixes.effectiveCustomerId))
    .leftJoin(parentPrefix, eq(parentPrefix.id, prefixes.parentId));
}

type RecordRow = Awaited<ReturnType<typeof recordQuery>>[number];

function toRecord(r: RecordRow): PrefixRecord {
  return {
    row: r.row,
    site:
      r.siteId != null && r.siteCode != null && r.siteName != null
        ? { id: r.siteId, code: r.siteCode, name: r.siteName }
        : null,
    customerName: r.customerName,
    effectiveCustomerName: r.effectiveCustomerName,
    parentEffectiveCustomerId: r.parentEffectiveCustomerId,
  };
}

const naturalOrder = [
  asc(prefixes.family),
  asc(prefixes.start),
  asc(prefixes.prefixLen),
  asc(prefixes.id),
] as const;

/** `(ip_start, prefix_len) IN (…)` – Punktabfragen auf dem UNIQUE-Index. */
function pointsCondition(points: readonly RangePoint[]): SQL {
  return sql`(${prefixes.start}, ${prefixes.prefixLen}) IN (${sql.join(
    points.map((p) => sql`(${p.start}, ${p.prefixLen})`),
    sql`, `,
  )})`;
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * „Oberste Ebene“: ohne Elternprefix – in der Kundensicht zusätzlich Prefixe, deren
 * Elternprefix dem Kunden nicht gehört (also für ihn nicht sichtbar ist).
 */
function rootCondition(visibility: Visibility): SQL | undefined {
  if (visibility.kind !== 'customers') return isNull(prefixes.parentId);
  const ids = [...visibility.customerIds];
  return or(
    isNull(prefixes.parentId),
    isNull(parentPrefix.effectiveCustomerId),
    sql`${parentPrefix.effectiveCustomerId} NOT IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})`,
  );
}

function filterConditions(visibility: Visibility, filter: PrefixListFilter): (SQL | undefined)[] {
  const conditions: (SQL | undefined)[] = [
    filter.deleted ? isNotNull(prefixes.deletedAt) : eq(prefixes.live, 1),
    prefixVisibility(visibility),
  ];
  if (filter.family) conditions.push(eq(prefixes.family, filter.family));
  if (filter.siteId) conditions.push(eq(prefixes.siteId, filter.siteId));
  if (filter.parentId === 'root') conditions.push(rootCondition(visibility));
  else if (filter.parentId) conditions.push(eq(prefixes.parentId, filter.parentId));
  if (filter.kind) conditions.push(eq(prefixes.kind, filter.kind));
  if (filter.role) conditions.push(eq(prefixes.role, filter.role));
  if (filter.status) conditions.push(eq(prefixes.status, filter.status));
  if (filter.customerId) conditions.push(eq(prefixes.effectiveCustomerId, filter.customerId));
  if (filter.q) {
    const pattern = `%${escapeLike(filter.q)}%`;
    conditions.push(
      or(
        like(prefixes.name, pattern),
        like(prefixes.description, pattern),
        like(prefixes.cidr, pattern),
      ),
    );
  }
  if (filter.containing) {
    conditions.push(eq(prefixes.family, filter.containing.family));
    conditions.push(
      filter.containing.points.length ? pointsCondition(filter.containing.points) : sql`FALSE`,
    );
  }
  if (filter.within) {
    conditions.push(eq(prefixes.family, filter.within.family));
    conditions.push(sql`${prefixes.start} BETWEEN ${filter.within.start} AND ${filter.within.end}`);
    conditions.push(sql`${prefixes.prefixLen} >= ${filter.within.prefixLen}`);
  }
  return conditions;
}

function cursorCondition(cursor: PrefixCursor): SQL {
  const start = Buffer.from(cursor.s, 'hex');
  // Die erste Klammer ist redundant, aber sargierbar: Sie gibt dem Optimierer eine Untergrenze
  // auf (family, ip_start), sodass tiefe Seiten nicht vom Tabellenanfang gelesen werden.
  return sql`(${prefixes.family} > ${cursor.f} OR (${prefixes.family} = ${cursor.f} AND ${prefixes.start} >= ${start}))
    AND (${prefixes.family} > ${cursor.f}
    OR (${prefixes.family} = ${cursor.f} AND (${prefixes.start} > ${start}
      OR (${prefixes.start} = ${start} AND (${prefixes.prefixLen} > ${cursor.l}
        OR (${prefixes.prefixLen} = ${cursor.l} AND ${prefixes.id} > ${cursor.i}))))))`;
}

/** Sichtbarer Prefix samt Bezeichnungen oder `null` (⇒ 404). */
export async function findPrefixRecord(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
  options: { includeDeleted?: boolean } = {},
): Promise<PrefixRecord | null> {
  const [row] = await recordQuery(db)
    .where(
      and(
        eq(prefixes.id, id),
        options.includeDeleted ? undefined : isNull(prefixes.deletedAt),
        prefixVisibility(visibility),
      ),
    )
    .limit(1);
  return row ? toRecord(row) : null;
}

/** Gefilterte Liste in natürlicher Reihenfolge (Eltern vor Kindern); liest `limit` Zeilen. */
export async function listPrefixRecords(
  db: DbOrTx,
  visibility: Visibility,
  filter: PrefixListFilter,
  page: { limit: number; cursor?: PrefixCursor | null },
): Promise<PrefixRecord[]> {
  const rows = await recordQuery(db)
    .where(
      and(
        ...filterConditions(visibility, filter),
        page.cursor ? cursorCondition(page.cursor) : undefined,
      ),
    )
    .orderBy(...naturalOrder)
    .limit(page.limit);
  return rows.map(toRecord);
}

/** Direkte Kinder (bzw. oberste Ebene bei `parentId = null`), sortiert nach Startadresse. */
export async function listChildRecords(
  db: DbOrTx,
  visibility: Visibility,
  parentId: number | null,
  options: { family?: 4 | 6 } = {},
): Promise<PrefixRecord[]> {
  const rows = await recordQuery(db)
    .where(
      and(
        ...filterConditions(visibility, { parentId: parentId ?? 'root', family: options.family }),
      ),
    )
    .orderBy(...naturalOrder);
  return rows.map(toRecord);
}

/** Sichtbare Prefixe zu Kandidatenblöcken, von der Wurzel abwärts (Brotkrumen). */
export async function findRecordsByPoints(
  db: DbOrTx,
  visibility: Visibility,
  family: 4 | 6,
  points: readonly RangePoint[],
): Promise<PrefixRecord[]> {
  if (points.length === 0) return [];
  const rows = await recordQuery(db)
    .where(
      and(
        eq(prefixes.family, family),
        eq(prefixes.live, 1),
        pointsCondition(points),
        prefixVisibility(visibility),
      ),
    )
    .orderBy(asc(prefixes.prefixLen));
  return rows.map(toRecord);
}

/** Anzahl sichtbarer direkter Kinder je Elternprefix (für die Baumansicht). */
export async function countChildren(
  db: DbOrTx,
  visibility: Visibility,
  parentIds: readonly number[],
): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  if (parentIds.length === 0) return result;
  const rows = await db
    .select({ parentId: prefixes.parentId, n: sql<number>`COUNT(*)` })
    .from(prefixes)
    .where(
      and(
        inArray(prefixes.parentId, [...parentIds]),
        eq(prefixes.live, 1),
        prefixVisibility(visibility),
      ),
    )
    .groupBy(prefixes.parentId);
  for (const row of rows) if (row.parentId != null) result.set(row.parentId, Number(row.n));
  return result;
}

// --- Auslastung (A §3.4) ----------------------------------------------------------------

/**
 * Größenverteilung der direkten Kinder je Container: `(parent_id, prefix_len, Anzahl)`.
 * Belegung ist eine Eigenschaft des Containers – bewusst ohne Sichtbarkeitsfilter; der Aufrufer
 * hat die Container selbst bereits mit `Visibility` geladen.
 */
export async function childSizeHistogram(
  db: DbOrTx,
  containerIds: readonly number[],
): Promise<{ parentId: number; prefixLen: number; n: number }[]> {
  if (containerIds.length === 0) return [];
  const rows = await db
    .select({
      parentId: prefixes.parentId,
      prefixLen: prefixes.prefixLen,
      n: sql<number>`COUNT(*)`,
    })
    .from(prefixes)
    .where(and(inArray(prefixes.parentId, [...containerIds]), eq(prefixes.live, 1)))
    .groupBy(prefixes.parentId, prefixes.prefixLen);
  return rows.flatMap((r) =>
    r.parentId == null ? [] : [{ parentId: r.parentId, prefixLen: r.prefixLen, n: Number(r.n) }],
  );
}

/**
 * Belegte Adresszeilen je Netz: gesamt und außerhalb der DHCP-Bereiche (die Bereiche zählen
 * als Ganzes, darin liegende Zeilen nicht doppelt). Mit `customerIds` nur Adressen dieser
 * Kunden (geteilte Netze in der Kundensicht).
 */
export async function addressCounts(
  db: DbOrTx,
  networkIds: readonly number[],
  options: { customerIds?: readonly number[] } = {},
): Promise<Map<number, { total: number; outsideDhcp: number }>> {
  const result = new Map<number, { total: number; outsideDhcp: number }>();
  if (networkIds.length === 0) return result;
  const inDhcp = sql`EXISTS (SELECT 1 FROM ${dhcpRanges} WHERE ${dhcpRanges.prefixId} = ${ipAddresses.prefixId} AND ${ipAddresses.address} BETWEEN ${dhcpRanges.start} AND ${dhcpRanges.end})`;
  const rows = await db
    .select({
      prefixId: ipAddresses.prefixId,
      total: sql<number>`COUNT(*)`,
      inDhcp: sql<number>`COALESCE(SUM(${inDhcp}), 0)`,
    })
    .from(ipAddresses)
    .where(
      and(
        inArray(ipAddresses.prefixId, [...networkIds]),
        options.customerIds ? inArray(ipAddresses.customerId, [...options.customerIds]) : undefined,
      ),
    )
    .groupBy(ipAddresses.prefixId);
  for (const row of rows) {
    const total = Number(row.total);
    result.set(row.prefixId, { total, outsideDhcp: total - Number(row.inDhcp) });
  }
  return result;
}

export async function dhcpRangesOf(
  db: DbOrTx,
  networkIds: readonly number[],
): Promise<DhcpRangeRow[]> {
  if (networkIds.length === 0) return [];
  return db
    .select()
    .from(dhcpRanges)
    .where(inArray(dhcpRanges.prefixId, [...networkIds]))
    .orderBy(asc(dhcpRanges.prefixId), asc(dhcpRanges.start));
}

// --- Struktur: Lesen unter Adressraum-Sperre (ungefiltert) ------------------------------

/**
 * Elternsuche per Punktabfrage (A §1.3): höchstens ein Treffer je Kandidat, keine Bereichssuche.
 * Als Abfrageobjekt, damit der Test den Plan mit EXPLAIN prüfen kann.
 */
export function candidateLookupQuery(db: DbOrTx, family: 4 | 6, points: readonly RangePoint[]) {
  return db
    .select()
    .from(prefixes)
    .where(and(eq(prefixes.family, family), eq(prefixes.live, 1), pointsCondition(points)));
}

/** Aktive Prefixe zu Kandidatenblöcken (Vorfahren eines Blocks oder Blöcke um eine Adresse). */
export async function findByPoints(
  tx: Tx,
  family: 4 | 6,
  points: readonly RangePoint[],
): Promise<PrefixRow[]> {
  if (points.length === 0) return [];
  return candidateLookupQuery(tx, family, points);
}

export interface DescendantRow {
  id: number;
  parentId: number | null;
  siteId: number | null;
  effectiveCustomerId: number | null;
  kind: PrefixKind;
  cidr: string;
  prefixLen: number;
}

/** Aktive Prefixe innerhalb eines Blocks (ohne den Block selbst) – Bereichsscan auf dem Index. */
export async function findDescendants(tx: Tx, block: BlockRange): Promise<DescendantRow[]> {
  return tx
    .select({
      id: prefixes.id,
      parentId: prefixes.parentId,
      siteId: prefixes.siteId,
      effectiveCustomerId: prefixes.effectiveCustomerId,
      kind: prefixes.kind,
      cidr: prefixes.cidr,
      prefixLen: prefixes.prefixLen,
    })
    .from(prefixes)
    .where(
      and(
        eq(prefixes.family, block.family),
        eq(prefixes.live, 1),
        sql`${prefixes.start} BETWEEN ${block.start} AND ${block.end}`,
        sql`${prefixes.prefixLen} > ${block.prefixLen}`,
      ),
    )
    .orderBy(asc(prefixes.start), asc(prefixes.prefixLen));
}

/** Bereiche der direkten Kinder eines Containers (Grundlage für freie Blöcke). */
export async function childRanges(
  db: DbOrTx,
  containerId: number,
): Promise<{ start: Buffer; end: Buffer; prefixLen: number }[]> {
  return db
    .select({ start: prefixes.start, end: prefixes.end, prefixLen: prefixes.prefixLen })
    .from(prefixes)
    .where(and(eq(prefixes.parentId, containerId), eq(prefixes.live, 1)))
    .orderBy(asc(prefixes.start));
}

export async function childRows(tx: Tx, parentId: number): Promise<PrefixRow[]> {
  return tx
    .select()
    .from(prefixes)
    .where(and(eq(prefixes.parentId, parentId), eq(prefixes.live, 1)))
    .orderBy(asc(prefixes.start));
}

/** Sperrt eine Prefixzeile – auch eine soft-gelöschte (Wiederherstellen). */
export async function lockPrefixAnyState(tx: Tx, id: number): Promise<PrefixRow | null> {
  const [row] = await tx.select().from(prefixes).where(eq(prefixes.id, id)).for('update');
  return row ?? null;
}

/** Standorte, die im Teilbaum unterhalb eines Blocks vorkommen (`null` = standortlos). */
export async function descendantSiteIds(tx: Tx, block: BlockRange): Promise<(number | null)[]> {
  const rows = await tx
    .selectDistinct({ siteId: prefixes.siteId })
    .from(prefixes)
    .where(
      and(
        eq(prefixes.family, block.family),
        eq(prefixes.live, 1),
        sql`${prefixes.start} BETWEEN ${block.start} AND ${block.end}`,
        sql`${prefixes.prefixLen} > ${block.prefixLen}`,
      ),
    );
  return rows.map((r) => r.siteId);
}

/** Netze im Teilbaum, deren VLAN nicht zum Standort `siteId` gehört. */
export async function descendantVlanMismatches(
  tx: Tx,
  block: BlockRange,
  siteId: number,
): Promise<string[]> {
  const rows = await tx
    .select({ cidr: prefixes.cidr })
    .from(prefixes)
    .innerJoin(networkSettings, eq(networkSettings.prefixId, prefixes.id))
    .where(
      and(
        eq(prefixes.family, block.family),
        eq(prefixes.live, 1),
        sql`${prefixes.start} BETWEEN ${block.start} AND ${block.end}`,
        sql`${prefixes.prefixLen} > ${block.prefixLen}`,
        sql`${networkSettings.vlanId} IS NOT NULL`,
        sql`NOT EXISTS (SELECT 1 FROM ${vlans} WHERE ${vlans.id} = ${networkSettings.vlanId} AND ${vlans.siteId} = ${siteId})`,
      ),
    )
    .limit(20);
  return rows.map((r) => r.cidr);
}

// --- Struktur: Schreiben ----------------------------------------------------------------

const ID_CHUNK = 1000;

export async function insertPrefix(tx: Tx, values: NewPrefixRow): Promise<number> {
  const [row] = await tx.insert(prefixes).values(values).$returningId();
  if (!row) throw new Error('insertPrefix: keine ID erhalten');
  return row.id;
}

/** Mehrere Prefixe anlegen (Aufteilen). IDs liefert anschließend {@link childRows}. */
export async function insertPrefixes(tx: Tx, rows: readonly NewPrefixRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 250) {
    await tx.insert(prefixes).values(rows.slice(i, i + 250));
  }
}

/**
 * Setzt den Elternprefix einer Liste von Prefixen (umhängen bzw. aufrücken).
 *
 * Bewusst über den Primärschlüssel statt über einen Bereich: Ein sperrender Bereichsscan liest
 * auch den Nachbarn hinter dem Bereichsende – etwa den ersten Datensatz der anderen
 * Adressfamilie – und kollidiert dann mit Transaktionen, die gar nicht denselben Adressraum
 * sperren (MariaDB-Fehler 1020 bei `innodb_snapshot_isolation`).
 * @returns Anzahl geänderter Prefixe
 */
export async function setParent(
  tx: Tx,
  ids: readonly number[],
  parentId: number | null,
): Promise<number> {
  let changed = 0;
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const [result] = await tx
      .update(prefixes)
      .set({ parentId })
      .where(inArray(prefixes.id, ids.slice(i, i + ID_CHUNK)));
    changed += result.affectedRows;
  }
  return changed;
}

export type PrefixFieldUpdate = Partial<
  Pick<
    NewPrefixRow,
    | 'name'
    | 'description'
    | 'siteId'
    | 'status'
    | 'internalNote'
    | 'kind'
    | 'parentId'
    | 'effectiveCustomerId'
  >
>;

/**
 * Ändert Felder und erhöht `version`, wenn die erwartete Version passt.
 * @returns `false` ⇒ zwischenzeitlich geändert
 */
export async function updatePrefixFields(
  tx: Tx,
  id: number,
  expectedVersion: number,
  values: PrefixFieldUpdate,
  actorId: number | null,
): Promise<boolean> {
  const [result] = await tx
    .update(prefixes)
    .set({ ...values, version: expectedVersion + 1, updatedBy: actorId })
    .where(and(eq(prefixes.id, id), eq(prefixes.version, expectedVersion)));
  return result.affectedRows === 1;
}

/** Vererbt einen Standort an den gesamten Teilbaum unterhalb eines Blocks. */
export async function cascadeSite(
  tx: Tx,
  block: BlockRange,
  siteId: number,
  actorId: number | null,
): Promise<number> {
  const rows = await tx
    .select({ id: prefixes.id })
    .from(prefixes)
    .where(
      and(
        eq(prefixes.family, block.family),
        eq(prefixes.live, 1),
        sql`${prefixes.start} BETWEEN ${block.start} AND ${block.end}`,
        sql`${prefixes.prefixLen} > ${block.prefixLen}`,
        sql`NOT (${prefixes.siteId} <=> ${siteId})`,
      ),
    );
  const ids = rows.map((r) => r.id);
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    await tx
      .update(prefixes)
      .set({ siteId, version: sql`${prefixes.version} + 1`, updatedBy: actorId })
      .where(inArray(prefixes.id, ids.slice(i, i + ID_CHUNK)));
  }
  return ids.length;
}

export async function softDeletePrefix(
  tx: Tx,
  id: number,
  expectedVersion: number,
  actorId: number | null,
): Promise<boolean> {
  const [result] = await tx
    .update(prefixes)
    .set({
      deletedAt: new Date(),
      deletedBy: actorId,
      version: expectedVersion + 1,
      updatedBy: actorId,
    })
    .where(and(eq(prefixes.id, id), eq(prefixes.version, expectedVersion)));
  return result.affectedRows === 1;
}

export async function undeletePrefix(
  tx: Tx,
  id: number,
  values: { parentId: number | null; siteId: number | null; effectiveCustomerId: number | null },
  actorId: number | null,
): Promise<void> {
  await tx
    .update(prefixes)
    .set({
      ...values,
      deletedAt: null,
      deletedBy: null,
      version: sql`${prefixes.version} + 1`,
      updatedBy: actorId,
    })
    .where(eq(prefixes.id, id));
}

// --- Netze löschen / wiederherstellen ---------------------------------------------------

export async function countNonGatewayAddresses(tx: Tx, networkId: number): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`COUNT(*)` })
    .from(ipAddresses)
    .where(and(eq(ipAddresses.prefixId, networkId), sql`${ipAddresses.status} <> 'gateway'`));
  return Number(row?.n ?? 0);
}

export interface NetworkSnapshot {
  settings: NetworkSettingsRow | null;
  dnsServers: string[];
  dhcpRanges: DhcpRangeRow[];
  gateways: (NetworkGatewayRow & { address: string })[];
}

/** Einstellungen, DNS, DHCP-Bereiche und Gateways eines Netzes (Snapshot fürs Audit). */
export async function loadNetworkSnapshot(tx: Tx, networkId: number): Promise<NetworkSnapshot> {
  const [settings] = await tx
    .select()
    .from(networkSettings)
    .where(eq(networkSettings.prefixId, networkId));
  const dns = await tx
    .select()
    .from(networkDnsServers)
    .where(eq(networkDnsServers.prefixId, networkId))
    .orderBy(asc(networkDnsServers.sort));
  const ranges = await tx
    .select()
    .from(dhcpRanges)
    .where(eq(dhcpRanges.prefixId, networkId))
    .orderBy(asc(dhcpRanges.start));
  const gateways = await tx
    .select({ gateway: networkGateways, address: ipAddresses.addressText })
    .from(networkGateways)
    .innerJoin(ipAddresses, eq(ipAddresses.id, networkGateways.ipAddressId))
    .where(eq(networkGateways.prefixId, networkId))
    .orderBy(asc(networkGateways.sort), asc(networkGateways.id));
  return {
    settings: settings ?? null,
    dnsServers: dns.map((d) => d.address),
    dhcpRanges: ranges,
    gateways: gateways.map((g) => ({ ...g.gateway, address: g.address })),
  };
}

/**
 * Entfernt Gateway-Zeilen und ihre Adresszeilen eines Netzes, das gelöscht wird.
 * Nur innerhalb von `withNetworkEditContext()` – sonst lehnen die Trigger ab.
 */
export async function deleteGatewayRows(tx: Tx, networkId: number): Promise<void> {
  await tx.delete(networkGateways).where(eq(networkGateways.prefixId, networkId));
  await tx
    .delete(ipAddresses)
    .where(and(eq(ipAddresses.prefixId, networkId), eq(ipAddresses.status, 'gateway')));
}

/** VLAN eines wiederhergestellten Netzes lösen, wenn es nicht mehr (zum Standort) passt. */
export async function clearStaleVlan(
  tx: Tx,
  networkId: number,
  siteId: number | null,
): Promise<boolean> {
  const [result] = await tx.execute(
    sql`UPDATE ${networkSettings} SET ${networkSettings.vlanId} = NULL
        WHERE ${networkSettings.prefixId} = ${networkId} AND ${networkSettings.vlanId} IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM ${vlans} WHERE ${vlans.id} = ${networkSettings.vlanId}
                            AND ${vlans.deletedAt} IS NULL AND ${vlans.siteId} <=> ${siteId})`,
  );
  return (result as unknown as { affectedRows: number }).affectedRows > 0;
}

/** Jüngster Lösch-Snapshot eines Prefix aus dem Audit-Log (Vorschlag der Gateways, A §1.3). */
export async function findDeleteSnapshot(
  tx: Tx,
  prefixId: number,
): Promise<Record<string, unknown> | null> {
  const [row] = await tx
    .select({ diff: auditLog.diff })
    .from(auditLog)
    .where(
      and(
        inArray(auditLog.entityType, ['prefix', 'network']),
        eq(auditLog.entityId, prefixId),
        inArray(auditLog.action, ['prefix.delete', 'network.delete']),
      ),
    )
    .orderBy(desc(auditLog.id))
    .limit(1);
  const diff = row?.diff as { snapshot?: unknown } | null | undefined;
  return diff && typeof diff.snapshot === 'object' && diff.snapshot !== null
    ? (diff.snapshot as Record<string, unknown>)
    : null;
}

// --- Aufteilen (A §3.3) -----------------------------------------------------------------

/**
 * Kopiert VLAN, DNS-Domain, DHCP-Modus und DNS-Server des aufgeteilten Netzes in jedes Kindnetz
 * und entfernt die Einstellungen am Elternteil (er ist danach ein Container).
 */
export async function moveSettingsToChildren(
  tx: Tx,
  parentId: number,
  childIds: readonly number[],
  actorId: number | null,
): Promise<void> {
  const [settings] = await tx
    .select()
    .from(networkSettings)
    .where(eq(networkSettings.prefixId, parentId));
  const dns = await tx
    .select()
    .from(networkDnsServers)
    .where(eq(networkDnsServers.prefixId, parentId));

  for (let i = 0; i < childIds.length; i += 250) {
    const chunk = childIds.slice(i, i + 250);
    await tx.insert(networkSettings).values(
      chunk.map((prefixId) => ({
        prefixId,
        vlanId: settings?.vlanId ?? null,
        dnsDomain: settings?.dnsDomain ?? null,
        dhcpMode: settings?.dhcpMode ?? 'none',
        dhcpNote: settings?.dhcpNote ?? null,
        createdBy: actorId,
        updatedBy: actorId,
      })),
    );
    if (dns.length) {
      await tx
        .insert(networkDnsServers)
        .values(
          chunk.flatMap((prefixId) =>
            dns.map((d) => ({ prefixId, sort: d.sort, address: d.address })),
          ),
        );
    }
  }
  await tx.delete(networkDnsServers).where(eq(networkDnsServers.prefixId, parentId));
  await tx.delete(networkSettings).where(eq(networkSettings.prefixId, parentId));
}

/** Ersetzt die DHCP-Bereiche des aufgeteilten Netzes durch die auf die Kinder verteilten Teile. */
export async function replaceDhcpRangesForSplit(
  tx: Tx,
  parentId: number,
  parts: readonly (typeof dhcpRanges.$inferInsert)[],
): Promise<void> {
  await tx.delete(dhcpRanges).where(eq(dhcpRanges.prefixId, parentId));
  for (let i = 0; i < parts.length; i += 250) {
    await tx.insert(dhcpRanges).values(parts.slice(i, i + 250));
  }
}

/**
 * Adresszeilen des aufgeteilten Netzes wandern in das Kindnetz, das sie enthält; die
 * Gateway-Zeilen folgen ihrer Adresse. Inhalt der Zeilen bleibt unverändert.
 * Nur innerhalb von `withNetworkEditContext()` (Gateway-Zeilen sind betroffen).
 * @returns Anzahl verschobener Adressen
 */
export async function moveAddressesToChildren(tx: Tx, parentId: number): Promise<number> {
  const [result] = await tx.execute(
    sql`UPDATE ${ipAddresses} AS a
          JOIN ${prefixes} AS c
            ON c.parent_id = ${parentId} AND c.deleted_at IS NULL
           AND a.address BETWEEN c.ip_start AND c.ip_end
           SET a.prefix_id = c.id
         WHERE a.prefix_id = ${parentId}`,
  );
  await tx.execute(
    sql`UPDATE ${networkGateways} AS g
          JOIN ${ipAddresses} AS a ON a.id = g.ip_address_id
           SET g.prefix_id = a.prefix_id
         WHERE g.prefix_id = ${parentId}`,
  );
  return (result as unknown as { affectedRows: number }).affectedRows;
}

export async function countAddresses(tx: Tx, networkId: number): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`COUNT(*)` })
    .from(ipAddresses)
    .where(eq(ipAddresses.prefixId, networkId));
  return Number(row?.n ?? 0);
}
