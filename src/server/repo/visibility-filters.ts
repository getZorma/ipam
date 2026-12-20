/**
 * Sichtbarkeitsfilter als SQL-Bedingungen (Plan A §2.4). Jede lesende Repo-Funktion bindet
 * genau einen dieser Filter ein – es gibt keinen Lesezugriff ohne `Visibility`.
 *
 * Jeder Filter prüft zuerst, dass das `Visibility`-Objekt aus `authz/visibility.ts` stammt
 * (`assertVisibility`), und liefert für leere ID-Listen sowie unbekannte Varianten `FALSE` –
 * im Zweifel sieht ein Akteur nichts.
 *
 * Besitzer: AP-02 (Grundfassung aus AP-00, abgesichert in tests/integration/repo-base.test.ts
 * und tests/integration/authz/).
 */
import 'server-only';
import { type SQL, eq, exists, inArray, isNull, or, sql } from 'drizzle-orm';
import { type Visibility, assertVisibility } from '../authz/visibility';
import { customers, ipAddresses, prefixes, sites, vlans } from '../db/schema';

const NOTHING = sql`FALSE`;
const EVERYTHING = undefined;

/** IDs als frische, geprüfte Liste; leer ⇒ der Aufrufer liefert `NOTHING`. */
function ids(values: readonly number[]): number[] {
  return values.filter((value) => Number.isSafeInteger(value) && value > 0);
}

/**
 * Prefixe/Netze:
 * - Standort-Scope: eigener Standort oder standortlos.
 * - Kunde: `effective_customer_id` gehört dem Kunden ODER das Netz enthält eine dem Kunden
 *   einzeln zugewiesene Adresse (geteiltes Netz – dort sieht er CIDR, Maske, Gateways, DNS).
 */
export function prefixVisibility(visibility: Visibility): SQL | undefined {
  assertVisibility(visibility);
  switch (visibility.kind) {
    case 'all':
      return EVERYTHING;
    case 'none':
      return NOTHING;
    case 'sites': {
      const siteIds = ids(visibility.siteIds);
      if (siteIds.length === 0) return NOTHING;
      return or(inArray(prefixes.siteId, siteIds), isNull(prefixes.siteId));
    }
    case 'customers': {
      const customerIds = ids(visibility.customerIds);
      if (customerIds.length === 0) return NOTHING;
      return or(
        inArray(prefixes.effectiveCustomerId, customerIds),
        exists(
          sql`(SELECT 1 FROM ${ipAddresses} WHERE ${ipAddresses.prefixId} = ${prefixes.id} AND ${inArray(ipAddresses.customerId, customerIds)})`,
        ),
      );
    }
    default:
      return NOTHING;
  }
}

/**
 * Adressen (die Abfrage muss `prefixes` über `ip_addresses.prefix_id` joinen):
 * - Standort-Scope: Standort des Netzes.
 * - Kunde: einzeln zugewiesene Adresse ODER Adresse in einem Netz des Kunden. In geteilten
 *   Netzen sind fremde Adressen damit unsichtbar; Gateway-Zeilen liefert der Netz-Vertrag.
 */
export function addressVisibility(visibility: Visibility): SQL | undefined {
  assertVisibility(visibility);
  switch (visibility.kind) {
    case 'all':
      return EVERYTHING;
    case 'none':
      return NOTHING;
    case 'sites': {
      const siteIds = ids(visibility.siteIds);
      if (siteIds.length === 0) return NOTHING;
      return or(inArray(prefixes.siteId, siteIds), isNull(prefixes.siteId));
    }
    case 'customers': {
      const customerIds = ids(visibility.customerIds);
      if (customerIds.length === 0) return NOTHING;
      return or(
        inArray(ipAddresses.customerId, customerIds),
        inArray(prefixes.effectiveCustomerId, customerIds),
      );
    }
    default:
      return NOTHING;
  }
}

/** Standorte: Kunden sehen Standorte nie als eigenes Objekt (nur den Namen an ihren Netzen). */
export function siteVisibility(visibility: Visibility): SQL | undefined {
  assertVisibility(visibility);
  switch (visibility.kind) {
    case 'all':
      return EVERYTHING;
    case 'sites': {
      const siteIds = ids(visibility.siteIds);
      return siteIds.length ? inArray(sites.id, siteIds) : NOTHING;
    }
    default:
      return NOTHING;
  }
}

/** VLANs gehören immer zu einem Standort; Kunden sehen sie nur als VLAN-ID an ihren Netzen. */
export function vlanVisibility(visibility: Visibility): SQL | undefined {
  assertVisibility(visibility);
  switch (visibility.kind) {
    case 'all':
      return EVERYTHING;
    case 'sites': {
      const siteIds = ids(visibility.siteIds);
      return siteIds.length ? inArray(vlans.siteId, siteIds) : NOTHING;
    }
    default:
      return NOTHING;
  }
}

/** Kunden: Betreiber sehen alle, Kundenbenutzer nur die eigenen Mandanten. */
export function customerVisibility(visibility: Visibility): SQL | undefined {
  assertVisibility(visibility);
  switch (visibility.kind) {
    case 'all':
    case 'sites':
      return EVERYTHING;
    case 'customers': {
      const customerIds = ids(visibility.customerIds);
      return customerIds.length ? inArray(customers.id, customerIds) : NOTHING;
    }
    default:
      return NOTHING;
  }
}

/** Nur aktive Zeilen einer Soft-Delete-Tabelle. */
export const live = (column: typeof prefixes.live | typeof sites.live) => eq(column, 1);
