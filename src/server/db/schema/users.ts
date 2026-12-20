/** Benutzer und Rollenzuordnung (Gesamtplan §3: eine gemeinsame `users`-Tabelle, `role_assignments` nach A). */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  mysqlEnum,
  mysqlTable,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { ROLES, ROLE_SOURCES, SCOPE_TYPES, USER_STATUSES, USER_TYPES } from '../../contracts/enums';
import { auditCols, createdCols, pk, ref, softDeleteCols, ts } from './_columns';
import { customers, sites } from './core';

export const users = mysqlTable(
  'users',
  {
    id: pk(),
    /** Legt fest, welche Rollen zulässig sind (staff: global/Standort, customer: Kunde). */
    type: mysqlEnum('type', USER_TYPES).notNull(),
    /** Heimat-Mandant; NULL = Betreiber. Weitere Kunden (Reseller) über `role_assignments`. */
    customerId: ref('customer_id').references(() => customers.id),
    username: varchar('username', { length: 64 }),
    /** Normalisiert (lowercase). */
    email: varchar('email', { length: 254 }).notNull(),
    displayName: varchar('display_name', { length: 200 }).notNull(),
    locale: varchar('locale', { length: 8 }).notNull().default('de'),
    status: mysqlEnum('status', USER_STATUSES).notNull().default('invited'),
    /** Argon2id-Hash inkl. Parameter; NULL = kein lokales Passwort (nur Entra oder eingeladen). */
    passwordHash: varchar('password_hash', { length: 255 }),
    passwordChangedAt: ts('password_changed_at'),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    /** Vom Admin für die Verknüpfung mit einer Entra-Identität vorgemerkt (B §1.4). */
    entraLinkPending: boolean('entra_link_pending').notNull().default(false),
    lastLoginAt: ts('last_login_at'),
    ...auditCols(),
    ...softDeleteCols(),
  },
  (t) => [
    uniqueIndex('users_email_live_uq').on(t.email, t.live),
    uniqueIndex('users_username_live_uq').on(t.username, t.live),
    index('users_customer_idx').on(t.customerId),
    check(
      'users_type_customer_chk',
      sql`(${t.type} = 'staff' AND ${t.customerId} IS NULL) OR (${t.type} = 'customer' AND ${t.customerId} IS NOT NULL)`,
    ),
  ],
);

/**
 * Benutzer ↔ Rolle ↔ Scope. Die Rollen selbst (Rolle → Rechte) sind Code (`src/server/authz`).
 * `scope_key` ist generiert (COALESCE(site_id, customer_id, 0)), damit der UNIQUE-Index
 * auch für globale Zuweisungen greift.
 */
export const roleAssignments = mysqlTable(
  'role_assignments',
  {
    id: pk(),
    userId: ref('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: mysqlEnum('role', ROLES).notNull(),
    scopeType: mysqlEnum('scope_type', SCOPE_TYPES).notNull(),
    siteId: ref('site_id').references(() => sites.id, { onDelete: 'cascade' }),
    customerId: ref('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    /** `entra_*` wird beim Login synchronisiert (B §1.2) und ist manuell nicht änderbar. */
    source: mysqlEnum('source', ROLE_SOURCES).notNull().default('manual'),
    scopeKey: bigint('scope_key', { mode: 'number', unsigned: true }).generatedAlwaysAs(
      sql`(COALESCE(\`site_id\`, \`customer_id\`, 0))`,
      { mode: 'stored' },
    ),
    ...createdCols(),
  },
  (t) => [
    uniqueIndex('role_assignments_uq').on(t.userId, t.role, t.scopeType, t.scopeKey),
    index('role_assignments_site_idx').on(t.siteId),
    index('role_assignments_customer_idx').on(t.customerId),
    check(
      'role_assignments_scope_chk',
      sql`(${t.scopeType} = 'global' AND ${t.siteId} IS NULL AND ${t.customerId} IS NULL) OR (${t.scopeType} = 'site' AND ${t.siteId} IS NOT NULL AND ${t.customerId} IS NULL) OR (${t.scopeType} = 'customer' AND ${t.customerId} IS NOT NULL AND ${t.siteId} IS NULL)`,
    ),
    check(
      'role_assignments_role_scope_chk',
      sql`(${t.role} = 'superadmin' AND ${t.scopeType} = 'global') OR (${t.role} IN ('netadmin', 'operator') AND ${t.scopeType} IN ('global', 'site')) OR ${t.role} = 'readonly' OR (${t.role} IN ('customer_admin', 'customer_user') AND ${t.scopeType} = 'customer')`,
    ),
  ],
);
