/**
 * Sichtbarkeitsfilter als SQL-Bedingungen (Plan A §2.4). Jede lesende Repo-Funktion bindet
 * genau einen dieser Filter ein – es gibt keinen Lesezugriff ohne `Visibility`.
 *
 * Grundfassung aus AP-00 (in tests/integration/repo-base.test.ts abgesichert); Besitzer AP-02.
 */
import 'server-only';
import { type SQL, eq, exists, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Visibility } from '../authz/visibility';
import { customers, ipAddresses, prefixes, sites, vlans } from '../db/schema';

const NOTHING = sql`FALSE`;
const EVERYTHING = undefined;

/**
 * Prefixe/Netze:
 * - Standort-Scope: eigener Standort oder standortlos.
 * - Kunde: `effective_customer_id` gehört dem Kunden ODER das Netz enthält eine dem Kunden
 *   einzeln zugewiesene Adresse (geteiltes Netz – dort sieht er CIDR, Maske, Gateways, DNS).
 */
export function prefixVisibility(visibility: Visibility): SQL | undefined {
  switch (visibility.kind) {
    case 'all':
      return EVERYTHING;
    case 'none':
      return NOTHING;
    case 'sites':
      return or(inArray(prefixes.siteId, [...visibility.siteIds]), isNull(prefixes.siteId));
    case 'customers': {
      const ids = [...visibility.customerIds];
      return or(
        inArray(prefixes.effectiveCustomerId, ids),
        exists(
          sql`(SELECT 1 FROM ${ipAddresses} WHERE ${ipAddresses.prefixId} = ${prefixes.id} AND ${inArray(ipAddresses.customerId, ids)})`,
        ),
      );
    }
  }
}

/**
 * Adressen (die Abfrage muss `prefixes` über `ip_addresses.prefix_id` joinen):
 * - Standort-Scope: Standort des Netzes.
 * - Kunde: einzeln zugewiesene Adresse ODER Adresse in einem Netz des Kunden. In geteilten
 *   Netzen sind fremde Adressen damit unsichtbar; Gateway-Zeilen liefert der Netz-Vertrag.
 */
export function addressVisibility(visibility: Visibility): SQL | undefined {
  switch (visibility.kind) {
    case 'all':
      return EVERYTHING;
    case 'none':
      return NOTHING;
    case 'sites':
      return or(inArray(prefixes.siteId, [...visibility.siteIds]), isNull(prefixes.siteId));
    case 'customers': {
      const ids = [...visibility.customerIds];
      return or(inArray(ipAddresses.customerId, ids), inArray(prefixes.effectiveCustomerId, ids));
    }
  }
}

/** Standorte: Kunden sehen Standorte nie als eigenes Objekt (nur den Namen an ihren Netzen). */
export function siteVisibility(visibility: Visibility): SQL | undefined {
  switch (visibility.kind) {
    case 'all':
      return EVERYTHING;
    case 'sites':
      return inArray(sites.id, [...visibility.siteIds]);
    case 'customers':
    case 'none':
      return NOTHING;
  }
}

export function vlanVisibility(visibility: Visibility): SQL | undefined {
  switch (visibility.kind) {
    case 'all':
      return EVERYTHING;
    case 'sites':
      return inArray(vlans.siteId, [...visibility.siteIds]);
    case 'customers':
    case 'none':
      return NOTHING;
  }
}

/** Kunden: Betreiber sehen alle, Kundenbenutzer nur die eigenen Mandanten. */
export function customerVisibility(visibility: Visibility): SQL | undefined {
  switch (visibility.kind) {
    case 'all':
    case 'sites':
      return EVERYTHING;
    case 'customers':
      return inArray(customers.id, [...visibility.customerIds]);
    case 'none':
      return NOTHING;
  }
}

/** Nur aktive Zeilen einer Soft-Delete-Tabelle. */
export const live = (column: typeof prefixes.live | typeof sites.live) => eq(column, 1);
