/**
 * Suche (AP-15, Plan A §3.5). Jede Abfrage bindet den Sichtbarkeitsfilter ihres Objekttyps ein.
 * Präfix-Suchen (`LIKE 'x%'`) laufen auf Indizes; Teilstring-Suchen (`LIKE '%x%'`) nur mit Limit.
 */
import 'server-only';
import { type SQL, and, asc, desc, eq, gte, isNull, or, sql } from 'drizzle-orm';
import type { Visibility } from '../authz/visibility';
import type { AddressStatus } from '../contracts/enums';
import type { DbOrTx } from '../db/client';
import { customers, ipAddresses, prefixes, sites, users, vlans } from '../db/schema';
import {
  addressVisibility,
  customerVisibility,
  prefixVisibility,
  siteVisibility,
  vlanVisibility,
} from './visibility-filters';

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);
/** `LIKE 'x%'` – nutzt den Index der Spalte. */
export const startsWith = (value: string) => `${escapeLike(value)}%`;
/** `LIKE '%x%'` – Tabellenscan, daher immer mit Limit. */
export const contains = (value: string) => `%${escapeLike(value)}%`;

const like = (column: SQL | typeof prefixes.name, pattern: string) =>
  sql`${column} LIKE ${pattern}`;

// --- Adressen ---------------------------------------------------------------------------

const addressSelect = {
  id: ipAddresses.id,
  addressText: ipAddresses.addressText,
  hostname: ipAddresses.hostname,
  description: ipAddresses.description,
  mac: ipAddresses.mac,
  prefixId: ipAddresses.prefixId,
  status: ipAddresses.status,
};
export type AddressHitRow = {
  id: number;
  addressText: string;
  status: AddressStatus;
  hostname: string | null;
  description: string | null;
  mac: string | null;
  prefixId: number;
};

function addressQuery(db: DbOrTx, visibility: Visibility, where: SQL | undefined, limit: number) {
  return db
    .select(addressSelect)
    .from(ipAddresses)
    .innerJoin(prefixes, eq(prefixes.id, ipAddresses.prefixId))
    .where(and(isNull(prefixes.deletedAt), addressVisibility(visibility), where))
    .orderBy(asc(ipAddresses.family), asc(ipAddresses.address))
    .limit(limit);
}

/** Exakte Adresse (UNIQUE `(family, address)`). */
export function addressesByValue(
  db: DbOrTx,
  visibility: Visibility,
  family: 4 | 6,
  address: Buffer,
  limit: number,
): Promise<AddressHitRow[]> {
  return addressQuery(
    db,
    visibility,
    and(eq(ipAddresses.family, family), eq(ipAddresses.address, address)),
    limit,
  );
}

/** MAC exakt (Index `mac`). */
export function addressesByMac(
  db: DbOrTx,
  visibility: Visibility,
  mac: string,
  limit: number,
): Promise<AddressHitRow[]> {
  return addressQuery(db, visibility, eq(ipAddresses.mac, mac), limit);
}

/** Hostname beginnt mit (Index `hostname`). */
export function addressesByHostnamePrefix(
  db: DbOrTx,
  visibility: Visibility,
  text: string,
  limit: number,
): Promise<AddressHitRow[]> {
  return addressQuery(db, visibility, like(sql`${ipAddresses.hostname}`, startsWith(text)), limit);
}

/** Teilstring in Hostname, Beschreibung, Adresstext oder MAC (mit Limit). */
export function addressesByText(
  db: DbOrTx,
  visibility: Visibility,
  text: string,
  limit: number,
): Promise<AddressHitRow[]> {
  const pattern = contains(text);
  return addressQuery(
    db,
    visibility,
    or(
      like(sql`${ipAddresses.hostname}`, pattern),
      like(sql`${ipAddresses.description}`, pattern),
      like(sql`${ipAddresses.addressText}`, startsWith(text)),
      like(sql`${ipAddresses.mac}`, pattern),
    ),
    limit,
  );
}

// --- Prefixe ----------------------------------------------------------------------------

const prefixSelect = {
  id: prefixes.id,
  cidr: prefixes.cidr,
  kind: prefixes.kind,
  name: prefixes.name,
  description: prefixes.description,
  prefixLen: prefixes.prefixLen,
};
export type PrefixHitRow = {
  id: number;
  cidr: string;
  kind: 'container' | 'network';
  name: string | null;
  description: string | null;
  prefixLen: number;
};

const livePrefixes = (visibility: Visibility) =>
  and(isNull(prefixes.deletedAt), prefixVisibility(visibility));

/**
 * Prefixe, die einen Block enthalten bzw. ihm gleichen – Punktabfragen auf
 * `(family, ip_start, prefix_len)` mit den Kandidaten aus `containingPrefixes()` (A §1.3).
 * Sortierung: spezifischster zuerst.
 */
export function prefixesByCandidates(
  db: DbOrTx,
  visibility: Visibility,
  family: 4 | 6,
  candidates: ReadonlyArray<{ start: Buffer; prefixLen: number }>,
): Promise<PrefixHitRow[]> {
  if (candidates.length === 0) return Promise.resolve([]);
  const points = candidates.map(
    (c) => sql`(${prefixes.start} = ${c.start} AND ${prefixes.prefixLen} = ${c.prefixLen})`,
  );
  return db
    .select(prefixSelect)
    .from(prefixes)
    .where(and(livePrefixes(visibility), eq(prefixes.family, family), or(...points)))
    .orderBy(desc(prefixes.prefixLen))
    .limit(candidates.length);
}

/** Prefixe innerhalb eines Blocks (Bereichsscan auf `(family, ip_start, …)`). */
export function prefixesWithin(
  db: DbOrTx,
  visibility: Visibility,
  family: 4 | 6,
  start: Buffer,
  end: Buffer,
  minPrefixLen: number,
  limit: number,
): Promise<PrefixHitRow[]> {
  return db
    .select(prefixSelect)
    .from(prefixes)
    .where(
      and(
        livePrefixes(visibility),
        eq(prefixes.family, family),
        sql`${prefixes.start} BETWEEN ${start} AND ${end}`,
        sql`${prefixes.end} <= ${end}`,
        gte(prefixes.prefixLen, minPrefixLen),
      ),
    )
    .orderBy(asc(prefixes.start), asc(prefixes.prefixLen))
    .limit(limit);
}

/** Name beginnt mit (Index `name`) oder CIDR-Text beginnt mit. */
export function prefixesByNamePrefix(
  db: DbOrTx,
  visibility: Visibility,
  text: string,
  limit: number,
): Promise<PrefixHitRow[]> {
  return db
    .select(prefixSelect)
    .from(prefixes)
    .where(
      and(
        livePrefixes(visibility),
        or(like(prefixes.name, startsWith(text)), like(sql`${prefixes.cidr}`, startsWith(text))),
      ),
    )
    .orderBy(asc(prefixes.family), asc(prefixes.start), asc(prefixes.prefixLen))
    .limit(limit);
}

/** Teilstring in Name oder Beschreibung (mit Limit). */
export function prefixesByText(
  db: DbOrTx,
  visibility: Visibility,
  text: string,
  limit: number,
): Promise<PrefixHitRow[]> {
  const pattern = contains(text);
  return db
    .select(prefixSelect)
    .from(prefixes)
    .where(
      and(
        livePrefixes(visibility),
        or(like(prefixes.name, pattern), like(sql`${prefixes.description}`, pattern)),
      ),
    )
    .orderBy(asc(prefixes.family), asc(prefixes.start), asc(prefixes.prefixLen))
    .limit(limit);
}

// --- Kunden, Standorte, VLANs, Benutzer -------------------------------------------------

export type CustomerHitRow = { id: number; customerNo: string; name: string };

/** Kundennummer/Name beginnt mit (Indizes) bzw. enthält (mit Limit). */
export function customersByText(
  db: DbOrTx,
  visibility: Visibility,
  text: string,
  mode: 'prefix' | 'contains',
  limit: number,
): Promise<CustomerHitRow[]> {
  const pattern = mode === 'prefix' ? startsWith(text) : contains(text);
  return db
    .select({ id: customers.id, customerNo: customers.customerNo, name: customers.name })
    .from(customers)
    .where(
      and(
        isNull(customers.deletedAt),
        customerVisibility(visibility),
        or(like(sql`${customers.customerNo}`, pattern), like(sql`${customers.name}`, pattern)),
      ),
    )
    .orderBy(asc(customers.name), asc(customers.id))
    .limit(limit);
}

export type SiteHitRow = { id: number; code: string; name: string };

export function sitesByText(
  db: DbOrTx,
  visibility: Visibility,
  text: string,
  limit: number,
): Promise<SiteHitRow[]> {
  return db
    .select({ id: sites.id, code: sites.code, name: sites.name })
    .from(sites)
    .where(
      and(
        isNull(sites.deletedAt),
        siteVisibility(visibility),
        or(like(sql`${sites.code}`, startsWith(text)), like(sql`${sites.name}`, contains(text))),
      ),
    )
    .orderBy(asc(sites.code))
    .limit(limit);
}

export type VlanHitRow = {
  id: number;
  vid: number;
  name: string;
  siteId: number;
  siteCode: string;
};

function vlanQuery(
  db: DbOrTx,
  visibility: Visibility,
  where: SQL | undefined,
  limit: number,
): Promise<VlanHitRow[]> {
  return db
    .select({
      id: vlans.id,
      vid: vlans.vid,
      name: vlans.name,
      siteId: vlans.siteId,
      siteCode: sites.code,
    })
    .from(vlans)
    .innerJoin(sites, eq(sites.id, vlans.siteId))
    .where(and(isNull(vlans.deletedAt), isNull(sites.deletedAt), vlanVisibility(visibility), where))
    .orderBy(asc(vlans.vid), asc(sites.code))
    .limit(limit);
}

export function vlansByVid(db: DbOrTx, visibility: Visibility, vid: number, limit: number) {
  return vlanQuery(db, visibility, eq(vlans.vid, vid), limit);
}

export function vlansByText(db: DbOrTx, visibility: Visibility, text: string, limit: number) {
  return vlanQuery(db, visibility, like(sql`${vlans.name}`, contains(text)), limit);
}

export type UserHitRow = {
  id: number;
  displayName: string;
  email: string;
  type: 'staff' | 'customer';
};

/**
 * Benutzer – nur für Akteure mit globaler Sicht und `user.manage` (Superadmin); der Service
 * prüft das Recht. Die Funktion verlangt deshalb `kind = 'all'`.
 */
export function usersByText(
  db: DbOrTx,
  visibility: Visibility,
  text: string,
  limit: number,
): Promise<UserHitRow[]> {
  if (visibility.kind !== 'all') return Promise.resolve([]);
  const pattern = startsWith(text);
  return db
    .select({ id: users.id, displayName: users.displayName, email: users.email, type: users.type })
    .from(users)
    .where(
      and(
        isNull(users.deletedAt),
        or(
          like(sql`${users.displayName}`, pattern),
          like(sql`${users.email}`, pattern),
          like(sql`${users.username}`, pattern),
        ),
      ),
    )
    .orderBy(asc(users.displayName), asc(users.id))
    .limit(limit);
}
