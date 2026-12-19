/** IPAM-Kern: Prefix-Hierarchie, Netzeinstellungen, Gateways, DHCP-Bereiche, Adressen, Zuweisungshistorie. */
import { sql } from 'drizzle-orm';
import {
  type AnyMySqlColumn,
  boolean,
  char,
  check,
  index,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  smallint,
  text,
  tinyint,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import {
  ADDRESS_STATUSES,
  ASSIGNMENT_TARGET_TYPES,
  DHCP_MODES,
  GATEWAY_ROLES,
  PREFIX_KINDS,
  PREFIX_ROLES,
  PREFIX_STATUSES,
} from '../../contracts/enums';
import {
  auditCols,
  binary16,
  createdCols,
  familyCol,
  pk,
  ref,
  softDeleteCols,
  ts,
  versionCol,
} from './_columns';
import { customers, sites, vlans } from './core';

/**
 * Hierarchie aus Containern und Netzen. Global eindeutig über
 * UNIQUE (family, ip_start, prefix_len, live). `parent_id` und `effective_customer_id`
 * werden ausschließlich von Prefix- bzw. Assignment-Service gepflegt.
 *
 * Die Bereichsspalten heißen in der DB `ip_start`/`ip_end` (END/START sind SQL-Schlüsselwörter).
 */
export const prefixes = mysqlTable(
  'prefixes',
  {
    id: pk(),
    family: familyCol(),
    start: binary16('ip_start').notNull(),
    end: binary16('ip_end').notNull(),
    prefixLen: tinyint('prefix_len', { unsigned: true }).notNull(),
    /** Kanonischer Text, z. B. `10.1.0.0/24` bzw. `2001:db8::/48`. */
    cidr: varchar('cidr', { length: 43 }).notNull(),
    kind: mysqlEnum('kind', PREFIX_KINDS).notNull(),
    role: mysqlEnum('role', PREFIX_ROLES).notNull().default('standard'),
    parentId: ref('parent_id').references((): AnyMySqlColumn => prefixes.id),
    /** NULL = standortübergreifend; Kinder erben den Standort des Elternprefix zwingend. */
    siteId: ref('site_id').references(() => sites.id),
    name: varchar('name', { length: 100 }),
    description: varchar('description', { length: 500 }),
    status: mysqlEnum('status', PREFIX_STATUSES).notNull().default('active'),
    /** Direkte Zuweisung. */
    customerId: ref('customer_id').references(() => customers.id),
    /** Geerbt vom nächsten zugewiesenen Vorfahren oder sich selbst – Grundlage des Mandantenfilters. */
    effectiveCustomerId: ref('effective_customer_id').references(() => customers.id),
    internalNote: text('internal_note'),
    version: versionCol(),
    ...auditCols(),
    ...softDeleteCols(),
  },
  (t) => [
    uniqueIndex('prefixes_range_live_uq').on(t.family, t.start, t.prefixLen, t.live),
    index('prefixes_range_idx').on(t.family, t.start, t.end),
    index('prefixes_parent_idx').on(t.parentId),
    index('prefixes_eff_customer_idx').on(t.effectiveCustomerId),
    index('prefixes_customer_idx').on(t.customerId),
    index('prefixes_site_idx').on(t.siteId),
    index('prefixes_name_idx').on(t.name),
    check('prefixes_family_chk', sql`${t.family} IN (4, 6)`),
    check('prefixes_range_chk', sql`${t.start} <= ${t.end}`),
    check(
      'prefixes_len_chk',
      sql`(${t.family} = 4 AND ${t.prefixLen} <= 32) OR (${t.family} = 6 AND ${t.prefixLen} <= 128)`,
    ),
    check(
      'prefixes_v4_pad_chk',
      sql`${t.family} = 6 OR (LEFT(${t.start}, 12) = x'000000000000000000000000' AND LEFT(${t.end}, 12) = x'000000000000000000000000')`,
    ),
  ],
);

/** 1:1 zu `prefixes` mit kind = 'network'. Nur über „Netz bearbeiten“ änderbar. */
export const networkSettings = mysqlTable('network_settings', {
  prefixId: ref('prefix_id')
    .primaryKey()
    .references(() => prefixes.id, { onDelete: 'cascade' }),
  /** VLAN muss zum Standort des Netzes gehören (Service-Regel). */
  vlanId: ref('vlan_id').references(() => vlans.id),
  dnsDomain: varchar('dns_domain', { length: 255 }),
  dhcpMode: mysqlEnum('dhcp_mode', DHCP_MODES).notNull().default('none'),
  dhcpNote: varchar('dhcp_note', { length: 255 }),
  version: versionCol(),
  ...auditCols(),
});

export const networkDnsServers = mysqlTable(
  'network_dns_servers',
  {
    prefixId: ref('prefix_id')
      .notNull()
      .references(() => prefixes.id, { onDelete: 'cascade' }),
    sort: smallint('sort', { unsigned: true }).notNull(),
    /** Darf außerhalb des Netzes liegen. */
    address: varchar('address', { length: 45 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.prefixId, t.sort] })],
);

/**
 * Nur belegte Adressen; „frei“ wird nie gespeichert. Kein Soft-Delete – Freigeben löscht hart,
 * der Vorher-Zustand steht im Audit-Log. Zeilen mit status = 'gateway' sind per Trigger
 * geschützt (nur mit Sitzungsvariable `@ipam_network_edit = 1`, A §2.3).
 */
export const ipAddresses = mysqlTable(
  'ip_addresses',
  {
    id: pk(),
    family: familyCol(),
    address: binary16('address').notNull(),
    /** Kanonisch (RFC 5952), für Suche und Anzeige. */
    addressText: varchar('address_text', { length: 39 }).notNull(),
    /** Muss kind = 'network' sein und die Adresse enthalten (Trigger). */
    prefixId: ref('prefix_id')
      .notNull()
      .references(() => prefixes.id),
    status: mysqlEnum('status', ADDRESS_STATUSES).notNull(),
    hostname: varchar('hostname', { length: 255 }),
    description: varchar('description', { length: 500 }),
    /** Kanonisch `aa:bb:cc:dd:ee:ff`. */
    mac: char('mac', { length: 17 }),
    /** Einzel-IP-Zuweisung. */
    customerId: ref('customer_id').references(() => customers.id),
    /** Vom Betrieb gesperrt: Kunden dürfen die Zeile nicht ändern/freigeben. */
    staffLocked: boolean('staff_locked').notNull().default(false),
    internalNote: text('internal_note'),
    version: versionCol(),
    ...auditCols(),
  },
  (t) => [
    uniqueIndex('ip_addresses_addr_uq').on(t.family, t.address),
    index('ip_addresses_prefix_addr_idx').on(t.prefixId, t.address),
    index('ip_addresses_customer_idx').on(t.customerId),
    index('ip_addresses_hostname_idx').on(t.hostname),
    index('ip_addresses_mac_idx').on(t.mac),
    check('ip_addresses_family_chk', sql`${t.family} IN (4, 6)`),
    check(
      'ip_addresses_v4_pad_chk',
      sql`${t.family} = 6 OR LEFT(${t.address}, 12) = x'000000000000000000000000'`,
    ),
  ],
);

/**
 * 0..n Gateways pro Netz. Schreibzugriffe nur über `networkService.editNetwork()` /
 * `createNetwork()` (Trigger + FK ON DELETE RESTRICT, A §2.3 Ebene 4).
 */
export const networkGateways = mysqlTable(
  'network_gateways',
  {
    id: pk(),
    prefixId: ref('prefix_id')
      .notNull()
      .references(() => prefixes.id),
    /** Genau eine Adresszeile mit status = 'gateway'. */
    ipAddressId: ref('ip_address_id')
      .notNull()
      .references(() => ipAddresses.id, { onDelete: 'restrict' }),
    role: mysqlEnum('role', GATEWAY_ROLES).notNull(),
    /** VRRP/HSRP-Gruppe; verbindet VIP und Member. */
    groupNo: smallint('group_no', { unsigned: true }),
    priority: smallint('priority', { unsigned: true }),
    device: varchar('device', { length: 100 }),
    isDefaultRoute: boolean('is_default_route').notNull().default(false),
    sort: smallint('sort', { unsigned: true }).notNull().default(0),
    note: varchar('note', { length: 255 }),
    ...auditCols(),
  },
  (t) => [
    uniqueIndex('network_gateways_ip_uq').on(t.ipAddressId),
    index('network_gateways_prefix_idx').on(t.prefixId, t.sort),
  ],
);

/** DHCP-Bereiche werden als Bereich gespeichert, nicht als Einzeladressen. */
export const dhcpRanges = mysqlTable(
  'dhcp_ranges',
  {
    id: pk(),
    prefixId: ref('prefix_id')
      .notNull()
      .references(() => prefixes.id, { onDelete: 'cascade' }),
    family: familyCol(),
    start: binary16('ip_start').notNull(),
    end: binary16('ip_end').notNull(),
    startText: varchar('start_text', { length: 39 }).notNull(),
    endText: varchar('end_text', { length: 39 }).notNull(),
    description: varchar('description', { length: 255 }),
    ...createdCols(),
  },
  (t) => [
    index('dhcp_ranges_prefix_idx').on(t.prefixId, t.start),
    check('dhcp_ranges_range_chk', sql`${t.start} <= ${t.end}`),
  ],
);

/**
 * Zuweisungen Netz↔Kunde und Einzel-IP↔Kunde mit Zeitraum. Der Adressbereich ist als Wert
 * kopiert und bleibt nach Löschung des Objekts auswertbar („Wem gehörte X am Datum Y?“).
 */
export const assignmentHistory = mysqlTable(
  'assignment_history',
  {
    id: pk(),
    customerId: ref('customer_id')
      .notNull()
      .references(() => customers.id),
    targetType: mysqlEnum('target_type', ASSIGNMENT_TARGET_TYPES).notNull(),
    family: familyCol(),
    /** Adresse: ip_start = ip_end. */
    start: binary16('ip_start').notNull(),
    end: binary16('ip_end').notNull(),
    /** CIDR bzw. Adresse als Text. */
    rangeText: varchar('range_text', { length: 43 }).notNull(),
    /** Verweise ohne FK. */
    prefixId: ref('prefix_id'),
    ipAddressId: ref('ip_address_id'),
    assignedAt: ts('assigned_at').notNull(),
    assignedBy: ref('assigned_by'),
    releasedAt: ts('released_at'),
    releasedBy: ref('released_by'),
    note: varchar('note', { length: 500 }),
  },
  (t) => [
    index('assignment_history_range_idx').on(t.family, t.start, t.end),
    index('assignment_history_customer_idx').on(t.customerId, t.releasedAt),
    index('assignment_history_prefix_idx').on(t.prefixId),
    index('assignment_history_address_idx').on(t.ipAddressId),
    check('assignment_history_range_chk', sql`${t.start} <= ${t.end}`),
  ],
);
