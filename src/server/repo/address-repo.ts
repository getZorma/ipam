/**
 * Repo der IP-Adressen (AP-09). Einzige Schicht mit Drizzle-Zugriff für `ip_addresses`
 * außerhalb der Gateway-Funktionen (`gateway-address-repo.ts`, AP-00/AP-08).
 *
 * Lesende Funktionen verlangen ein `Visibility`-Argument und binden `addressVisibility()` ein.
 * Funktionen mit `Tx` im Namen bzw. als erstem Parameter lesen ungefiltert und sind nur
 * innerhalb einer Transaktion nach Sichtbarkeits- und Rechteprüfung zu verwenden.
 */
import 'server-only';
import { type SQL, and, asc, eq, gt, inArray, isNotNull, isNull, like, or, sql } from 'drizzle-orm';
import type { Visibility } from '../authz/visibility';
import type { AddressStatus, GatewayRole, IpFamily } from '../contracts/enums';
import type { DbOrTx, Tx } from '../db/client';
import {
  assignmentHistory,
  customers,
  dhcpRanges,
  ipAddresses,
  networkGateways,
  prefixes,
} from '../db/schema';
import type { AddressRow, DhcpRangeRow, NewAddressRow, PrefixRow } from './rows';
import { addressVisibility } from './visibility-filters';

/** Netzangaben, die der Adress-Service zu jeder Adresszeile braucht. */
export type AddressNetwork = Pick<
  PrefixRow,
  'id' | 'family' | 'start' | 'end' | 'prefixLen' | 'cidr' | 'siteId' | 'effectiveCustomerId'
>;

/** Adresszeile samt Netz, Gateway-Rolle und Name des einzeln zugewiesenen Kunden. */
export interface AddressRecord {
  address: AddressRow;
  network: AddressNetwork;
  gatewayRole: GatewayRole | null;
  customerName: string | null;
}

const networkColumns = {
  id: prefixes.id,
  family: prefixes.family,
  start: prefixes.start,
  end: prefixes.end,
  prefixLen: prefixes.prefixLen,
  cidr: prefixes.cidr,
  siteId: prefixes.siteId,
  effectiveCustomerId: prefixes.effectiveCustomerId,
};

function selectRecords(db: DbOrTx) {
  return db
    .select({
      address: ipAddresses,
      network: networkColumns,
      gatewayRole: networkGateways.role,
      customerName: customers.name,
    })
    .from(ipAddresses)
    .innerJoin(prefixes, eq(prefixes.id, ipAddresses.prefixId))
    .leftJoin(networkGateways, eq(networkGateways.ipAddressId, ipAddresses.id))
    .leftJoin(customers, eq(customers.id, ipAddresses.customerId));
}

/** `LIKE`-Muster mit maskierten Platzhaltern. */
function startsWith(text: string): string {
  return `${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
function contains(text: string): string {
  return `%${startsWith(text)}`;
}

export interface AddressTextFilter {
  /** Exakte Adresse (16 Byte), wenn die Suche eine IP ist. */
  exact?: { family: IpFamily; address: Buffer } | null;
  /** Bereich, wenn die Suche ein CIDR ist. */
  range?: { family: IpFamily; start: Buffer; end: Buffer } | null;
  /** Freitext: Präfix auf Hostname/Adresstext/MAC, Teiltext in der Beschreibung. */
  text?: string | null;
}

function textCondition(filter: AddressTextFilter | undefined): SQL | undefined {
  if (!filter) return undefined;
  if (filter.exact) {
    return and(
      eq(ipAddresses.family, filter.exact.family),
      eq(ipAddresses.address, filter.exact.address),
    );
  }
  if (filter.range) {
    return and(
      eq(ipAddresses.family, filter.range.family),
      sql`${ipAddresses.address} BETWEEN ${filter.range.start} AND ${filter.range.end}`,
    );
  }
  if (filter.text) {
    const prefix = startsWith(filter.text.toLowerCase());
    return or(
      like(ipAddresses.hostname, prefix),
      like(ipAddresses.addressText, prefix),
      like(ipAddresses.mac, prefix),
      like(ipAddresses.description, contains(filter.text)),
    );
  }
  return undefined;
}

// --- Lesen (mit Sichtbarkeit) -----------------------------------------------------------

export async function findAddressRecord(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
): Promise<AddressRecord | null> {
  const [row] = await selectRecords(db)
    .where(and(eq(ipAddresses.id, id), addressVisibility(visibility)))
    .limit(1);
  return row ?? null;
}

/** Sichtbare Adressen zu IDs (Bulk); fehlende IDs fehlen im Ergebnis. */
export async function findAddressRecords(
  db: DbOrTx,
  visibility: Visibility,
  ids: readonly number[],
): Promise<AddressRecord[]> {
  if (ids.length === 0) return [];
  return selectRecords(db)
    .where(and(inArray(ipAddresses.id, [...ids]), addressVisibility(visibility)))
    .orderBy(asc(ipAddresses.id));
}

export interface NetworkAddressFilter {
  status?: AddressStatus;
  search?: AddressTextFilter;
  /** Keyset: Adressen größer als dieser Wert. */
  after?: Buffer | null;
  limit: number;
}

/** Belegte Adressen eines Netzes in Adressreihenfolge (Index `(prefix_id, address)`). */
export async function listNetworkAddressRecords(
  db: DbOrTx,
  visibility: Visibility,
  networkId: number,
  filter: NetworkAddressFilter,
): Promise<AddressRecord[]> {
  return selectRecords(db)
    .where(
      and(
        eq(ipAddresses.prefixId, networkId),
        addressVisibility(visibility),
        filter.status ? eq(ipAddresses.status, filter.status) : undefined,
        textCondition(filter.search),
        filter.after ? gt(ipAddresses.address, filter.after) : undefined,
      ),
    )
    .orderBy(asc(ipAddresses.address))
    .limit(filter.limit);
}

export interface AddressListFilter {
  status?: AddressStatus;
  siteId?: number;
  customerId?: number;
  /** Nur einzeln zugewiesene Adressen; optional eingeschränkt auf diese Kunden. */
  assignedOnly?: { customerIds: readonly number[] | null } | null;
  search?: AddressTextFilter;
  after?: { family: IpFamily; address: Buffer } | null;
  limit: number;
}

/** Netzübergreifende Liste, sortiert nach (Familie, Adresse) – Index `(family, address)`. */
export async function listAddressRecords(
  db: DbOrTx,
  visibility: Visibility,
  filter: AddressListFilter,
): Promise<AddressRecord[]> {
  const after = filter.after;
  return selectRecords(db)
    .where(
      and(
        addressVisibility(visibility),
        filter.status ? eq(ipAddresses.status, filter.status) : undefined,
        filter.siteId ? eq(prefixes.siteId, filter.siteId) : undefined,
        filter.customerId
          ? or(
              eq(ipAddresses.customerId, filter.customerId),
              eq(prefixes.effectiveCustomerId, filter.customerId),
            )
          : undefined,
        filter.assignedOnly
          ? filter.assignedOnly.customerIds
            ? inArray(ipAddresses.customerId, [...filter.assignedOnly.customerIds])
            : isNotNull(ipAddresses.customerId)
          : undefined,
        textCondition(filter.search),
        after
          ? or(
              gt(ipAddresses.family, after.family),
              and(eq(ipAddresses.family, after.family), gt(ipAddresses.address, after.address)),
            )
          : undefined,
      ),
    )
    .orderBy(asc(ipAddresses.family), asc(ipAddresses.address))
    .limit(filter.limit);
}

/**
 * Welcher der Kunden hat im Netz eine einzeln zugewiesene Adresse? (Geteiltes Netz: macht
 * das Netz für den Kunden sichtbar und ist der Objektbezug der Leseprüfung.)
 */
export async function findCustomerWithAddressInNetwork(
  db: DbOrTx,
  networkId: number,
  customerIds: readonly number[],
): Promise<number | null> {
  if (customerIds.length === 0) return null;
  const [row] = await db
    .select({ customerId: ipAddresses.customerId })
    .from(ipAddresses)
    .where(
      and(eq(ipAddresses.prefixId, networkId), inArray(ipAddresses.customerId, [...customerIds])),
    )
    .limit(1);
  return row?.customerId ?? null;
}

/** DHCP-Bereiche der Netze (Netze hat der Aufrufer bereits als sichtbar geprüft). */
export async function listDhcpRanges(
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

/**
 * Alle belegten Adresswerte eines Netzes (inkl. Gateways), aufsteigend. Grundlage von
 * „nächste freie IP“ – das Ergebnis verlässt den Service nie als Zeilen.
 */
export async function listOccupiedValues(db: DbOrTx, networkId: number): Promise<Buffer[]> {
  const rows = await db
    .select({ address: ipAddresses.address })
    .from(ipAddresses)
    .where(eq(ipAddresses.prefixId, networkId))
    .orderBy(asc(ipAddresses.address));
  return rows.map((r) => r.address);
}

/** Belegte Zeile zu einer Adresse (global eindeutig), ungefiltert – nur in Tx. */
export async function findAddressByValueTx(
  tx: Tx,
  family: IpFamily,
  address: Buffer,
): Promise<AddressRow | null> {
  const [row] = await tx
    .select()
    .from(ipAddresses)
    .where(and(eq(ipAddresses.family, family), eq(ipAddresses.address, address)))
    .limit(1);
  return row ?? null;
}

// --- Sperren und Schreiben (nur Tx) -----------------------------------------------------

/** Sperrt Adresszeilen in ID-Reihenfolge (nach den Netzzeilen). */
export async function lockAddresses(tx: Tx, ids: readonly number[]): Promise<AddressRow[]> {
  if (ids.length === 0) return [];
  return tx
    .select()
    .from(ipAddresses)
    .where(inArray(ipAddresses.id, [...ids]))
    .orderBy(asc(ipAddresses.id))
    .for('update');
}

/** Legt Adresszeilen an (nie `status = 'gateway'` – das verhindert zusätzlich der Trigger). */
export async function insertAddresses(tx: Tx, rows: readonly NewAddressRow[]): Promise<number[]> {
  if (rows.length === 0) return [];
  if (rows.some((r) => r.status === 'gateway')) {
    throw new Error('insertAddresses: Gateway-Zeilen schreibt nur der Netz-Service');
  }
  const ids = await tx
    .insert(ipAddresses)
    .values([...rows])
    .$returningId();
  return ids.map((r) => r.id);
}

export type AddressPatch = Partial<
  Pick<AddressRow, 'status' | 'hostname' | 'description' | 'mac' | 'staffLocked' | 'internalNote'>
>;

/**
 * Ändert eine Adresszeile mit optimistischer Sperre; Gateway-Zeilen bleiben unberührt.
 * @returns `false` ⇒ Version passt nicht (oder Zeile ist/ wurde Gateway).
 */
export async function updateAddressRow(
  tx: Tx,
  id: number,
  expectedVersion: number,
  patch: AddressPatch,
  updatedBy: number | null,
): Promise<boolean> {
  const [result] = await tx
    .update(ipAddresses)
    .set({ ...patch, version: sql`${ipAddresses.version} + 1`, updatedBy })
    .where(
      and(
        eq(ipAddresses.id, id),
        eq(ipAddresses.version, expectedVersion),
        sql`${ipAddresses.status} <> 'gateway'`,
      ),
    );
  return result.affectedRows === 1;
}

/** Bulk-Änderung; liefert die Zahl geänderter Zeilen. */
export async function updateAddressRows(
  tx: Tx,
  ids: readonly number[],
  patch: AddressPatch,
  updatedBy: number | null,
): Promise<number> {
  if (ids.length === 0) return 0;
  const [result] = await tx
    .update(ipAddresses)
    .set({ ...patch, version: sql`${ipAddresses.version} + 1`, updatedBy })
    .where(and(inArray(ipAddresses.id, [...ids]), sql`${ipAddresses.status} <> 'gateway'`));
  return result.affectedRows;
}

/** Hartes Löschen (Freigeben); Gateway-Zeilen werden nie gelöscht. */
export async function deleteAddressRows(tx: Tx, ids: readonly number[]): Promise<number> {
  if (ids.length === 0) return 0;
  const [result] = await tx
    .delete(ipAddresses)
    .where(and(inArray(ipAddresses.id, [...ids]), sql`${ipAddresses.status} <> 'gateway'`));
  return result.affectedRows;
}

/** Offene Einzel-IP-Zuweisungen der Adressen in der Historie beenden. */
export async function endAddressAssignments(
  tx: Tx,
  addressIds: readonly number[],
  releasedBy: number | null,
  releasedAt: Date,
): Promise<void> {
  if (addressIds.length === 0) return;
  await tx
    .update(assignmentHistory)
    .set({ releasedAt, releasedBy })
    .where(
      and(
        eq(assignmentHistory.targetType, 'address'),
        inArray(assignmentHistory.ipAddressId, [...addressIds]),
        isNull(assignmentHistory.releasedAt),
      ),
    );
}

/** Zeilen erneut laden (nach dem Schreiben, für die DTOs) – ungefiltert, nur in Tx. */
export async function loadAddressRecordsTx(
  tx: Tx,
  ids: readonly number[],
): Promise<AddressRecord[]> {
  if (ids.length === 0) return [];
  return selectRecords(tx)
    .where(inArray(ipAddresses.id, [...ids]))
    .orderBy(asc(ipAddresses.address));
}
