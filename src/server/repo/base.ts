/**
 * Gemeinsame Lese- und Sperrfunktionen des Repo-Layers (AP-00, eingefroren).
 *
 * Sie entkoppeln die parallel entstehenden Service-Pakete: AP-08, AP-09, AP-10, AP-15, AP-16
 * und B4 brauchen Prefix-/Adresszeilen, ohne auf `prefixRepo` (AP-07) bzw. `addressRepo`
 * (AP-09) warten zu müssen. Paket-eigene Abfragen gehören in die jeweiligen Repos.
 */
import 'server-only';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Visibility } from '../authz/visibility';
import { type DbOrTx, type Tx, getDb } from '../db/client';
import { customers, ipAddresses, prefixes, sites } from '../db/schema';
import type { AddressRow, CustomerRow, PrefixRow, SiteRow } from './rows';
import {
  addressVisibility,
  customerVisibility,
  prefixVisibility,
  siteVisibility,
} from './visibility-filters';

/**
 * Datenbank-Handle für Lesezugriffe außerhalb einer Transaktion. Services dürfen den Client
 * nicht direkt importieren (dependency-cruiser); sie reichen dieses Handle an Repo-Funktionen
 * weiter: `findPrefix(readDb(), visibility, id)`. Schreiben immer in `withTx()`.
 */
export function readDb(): DbOrTx {
  return getDb();
}

/** Sichtbarer Prefix oder `null` (⇒ der Service antwortet mit 404). */
export async function findPrefix(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
  options: { includeDeleted?: boolean } = {},
): Promise<PrefixRow | null> {
  const [row] = await db
    .select()
    .from(prefixes)
    .where(
      and(
        eq(prefixes.id, id),
        options.includeDeleted ? undefined : isNull(prefixes.deletedAt),
        prefixVisibility(visibility),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Sperrt eine Prefix-/Netzzeile (`SELECT … FOR UPDATE`) und liefert sie ungefiltert.
 * Sperrreihenfolge: Adressraum → Netzzeile → Adresse. Sichtbarkeit und Rechte prüft der
 * Service vorher bzw. am Ergebnis; diese Funktion ist bewusst nur mit `Tx` aufrufbar.
 */
export async function lockPrefix(tx: Tx, id: number): Promise<PrefixRow | null> {
  const [row] = await tx
    .select()
    .from(prefixes)
    .where(and(eq(prefixes.id, id), isNull(prefixes.deletedAt)))
    .for('update');
  return row ?? null;
}

/** Sichtbare Adresse samt Netzzeile oder `null`. */
export async function findAddress(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
): Promise<{ address: AddressRow; network: PrefixRow } | null> {
  const [row] = await db
    .select({ address: ipAddresses, network: prefixes })
    .from(ipAddresses)
    .innerJoin(prefixes, eq(prefixes.id, ipAddresses.prefixId))
    .where(and(eq(ipAddresses.id, id), addressVisibility(visibility)))
    .limit(1);
  return row ?? null;
}

/** Sperrt eine Adresszeile (nach der Netzzeile). */
export async function lockAddress(tx: Tx, id: number): Promise<AddressRow | null> {
  const [row] = await tx.select().from(ipAddresses).where(eq(ipAddresses.id, id)).for('update');
  return row ?? null;
}

/** Belegte Adresszeilen eines Netzes zu gegebenen Adressen (Konfliktprüfung, ungefiltert, nur in Tx). */
export async function findAddressesByValue(
  tx: Tx,
  networkId: number,
  addresses: readonly Buffer[],
): Promise<AddressRow[]> {
  if (addresses.length === 0) return [];
  return tx
    .select()
    .from(ipAddresses)
    .where(and(eq(ipAddresses.prefixId, networkId), inArray(ipAddresses.address, [...addresses])));
}

export async function findSite(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
  options: { includeDeleted?: boolean } = {},
): Promise<SiteRow | null> {
  const [row] = await db
    .select()
    .from(sites)
    .where(
      and(
        eq(sites.id, id),
        options.includeDeleted ? undefined : isNull(sites.deletedAt),
        siteVisibility(visibility),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function findCustomer(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
  options: { includeDeleted?: boolean } = {},
): Promise<CustomerRow | null> {
  const [row] = await db
    .select()
    .from(customers)
    .where(
      and(
        eq(customers.id, id),
        options.includeDeleted ? undefined : isNull(customers.deletedAt),
        customerVisibility(visibility),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Erhöht `version` einer Prefixzeile, wenn die erwartete Version passt.
 * @returns `false` ⇒ zwischenzeitlich geändert (`VersionConflictError`).
 */
export async function bumpPrefixVersion(
  tx: Tx,
  id: number,
  expectedVersion: number,
  updatedBy: number | null,
): Promise<boolean> {
  const [result] = await tx
    .update(prefixes)
    .set({ version: sql`${prefixes.version} + 1`, updatedBy })
    .where(and(eq(prefixes.id, id), eq(prefixes.version, expectedVersion)));
  return result.affectedRows === 1;
}
