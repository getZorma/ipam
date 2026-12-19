/** Stammdaten: Adressräume (Sperrobjekt), Standorte, VLANs, Kunden. */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  mysqlEnum,
  mysqlTable,
  smallint,
  text,
  tinyint,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { CUSTOMER_STATUSES } from '../../contracts/enums';
import { auditCols, nowDefault, pk, ref, softDeleteCols, ts } from './_columns';

/**
 * Eine Zeile je Adressfamilie (4, 6). Es gibt keine VRFs: jede IP und jedes Netz existiert
 * systemweit genau einmal. Die Zeile ist das Sperrobjekt für Strukturänderungen
 * (`SELECT family FROM address_spaces WHERE family = ? FOR UPDATE`, A §1.4 / Gesamtplan §3).
 */
export const addressSpaces = mysqlTable(
  'address_spaces',
  {
    family: tinyint('family', { unsigned: true }).$type<4 | 6>().primaryKey(),
    name: varchar('name', { length: 32 }).notNull(),
    createdAt: ts('created_at').notNull().default(nowDefault),
  },
  (t) => [check('address_spaces_family_chk', sql`${t.family} IN (4, 6)`)],
);

export const sites = mysqlTable(
  'sites',
  {
    id: pk(),
    code: varchar('code', { length: 16 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    street: varchar('street', { length: 200 }),
    zip: varchar('zip', { length: 16 }),
    city: varchar('city', { length: 100 }),
    country: varchar('country', { length: 2 }),
    description: varchar('description', { length: 500 }),
    ...auditCols(),
    ...softDeleteCols(),
  },
  (t) => [uniqueIndex('sites_code_live_uq').on(t.code, t.live)],
);

export const vlans = mysqlTable(
  'vlans',
  {
    id: pk(),
    siteId: ref('site_id')
      .notNull()
      .references(() => sites.id),
    vid: smallint('vid', { unsigned: true }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    description: varchar('description', { length: 500 }),
    ...auditCols(),
    ...softDeleteCols(),
  },
  (t) => [
    uniqueIndex('vlans_site_vid_live_uq').on(t.siteId, t.vid, t.live),
    check('vlans_vid_chk', sql`${t.vid} BETWEEN 1 AND 4094`),
  ],
);

export const customers = mysqlTable(
  'customers',
  {
    id: pk(),
    customerNo: varchar('customer_no', { length: 32 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    /** `suspended` sperrt alle Kundenlogins dieses Mandanten. */
    status: mysqlEnum('status', CUSTOMER_STATUSES).notNull().default('active'),
    contactEmail: varchar('contact_email', { length: 254 }),
    /** 2FA für alle Benutzer dieses Kunden erzwingen (Standard: aus; Gesamtplan §3). */
    require2fa: boolean('require_2fa').notNull().default(false),
    /** Nie in Kunden-DTOs. */
    internalNote: text('internal_note'),
    ...auditCols(),
    ...softDeleteCols(),
  },
  (t) => [
    uniqueIndex('customers_no_live_uq').on(t.customerNo, t.live),
    index('customers_name_idx').on(t.name),
  ],
);
