/** Systemzustand, gemeinsames Audit-Log, Import-Jobs. */
import { sql } from 'drizzle-orm';
import { check, index, longtext, mysqlEnum, mysqlTable, varchar } from 'drizzle-orm/mysql-core';
import {
  AUDIT_ACTOR_TYPES,
  AUTH_METHODS,
  IMPORT_STATUSES,
  IMPORT_TYPES,
} from '../../contracts/enums';
import { jsonText, nowDefault, pk, ref, ts } from './_columns';
import { users } from './users';

/**
 * Schlüssel/Wert-Zustand (Wartungsmodus, Schema-Meta, Update-Check, Richtlinien).
 * Bekannte Schlüssel und ihre Wert-Schemata: `src/server/contracts/system.ts`.
 * Wird auch von `ipamctl` direkt per SQL geschrieben (Wartungsmodus) – Spaltennamen sind Vertrag.
 */
export const systemState = mysqlTable(
  'system_state',
  {
    key: varchar('state_key', { length: 64 }).primaryKey(),
    value: jsonText<unknown>('value').notNull(),
    updatedAt: ts('updated_at').notNull().default(nowDefault),
    updatedBy: ref('updated_by'),
  },
  (t) => [check('system_state_value_chk', sql`JSON_VALID(${t.value})`)],
);

/**
 * Ein gemeinsames, append-only Audit-Log (Schema von A, `ip`/`actor_type` von B).
 * Trigger lehnen UPDATE/DELETE ab; der App-DB-Benutzer erhält nur SELECT, INSERT.
 * Bewusst ohne Fremdschlüssel: Einträge überleben das Löschen der Objekte.
 */
export const auditLog = mysqlTable(
  'audit_log',
  {
    id: pk(),
    ts: ts('ts').notNull().default(nowDefault),
    actorUserId: ref('actor_user_id'),
    /** Kopie des Anzeigenamens – bleibt nach Benutzerlöschung lesbar. */
    actorLabel: varchar('actor_label', { length: 255 }).notNull(),
    actorType: mysqlEnum('actor_type', AUDIT_ACTOR_TYPES).notNull(),
    authMethod: mysqlEnum('auth_method', AUTH_METHODS),
    ip: varchar('ip', { length: 45 }),
    requestId: varchar('request_id', { length: 64 }),
    /** z. B. `address.update`, `network.gateways.update`, `auth.login.success`. */
    action: varchar('action', { length: 64 }).notNull(),
    entityType: varchar('entity_type', { length: 32 }).notNull(),
    entityId: ref('entity_id'),
    /** z. B. `10.1.2.3`. */
    entityLabel: varchar('entity_label', { length: 255 }),
    /** Effektiver Mandant/Standort zum Zeitpunkt – für gefilterte Ansichten. */
    customerId: ref('customer_id'),
    siteId: ref('site_id'),
    /** `{feld: [alt, neu]}`; bei Löschung vollständiger Snapshot. */
    diff: jsonText<Record<string, unknown>>('diff'),
    /** Pflicht bei Gateway-Änderungen. */
    reason: varchar('reason', { length: 500 }),
  },
  (t) => [
    index('audit_log_entity_idx').on(t.entityType, t.entityId, t.ts),
    index('audit_log_customer_idx').on(t.customerId, t.ts),
    index('audit_log_actor_idx').on(t.actorUserId, t.ts),
    index('audit_log_action_idx').on(t.action, t.ts),
    index('audit_log_ts_idx').on(t.ts),
    check('audit_log_diff_chk', sql`${t.diff} IS NULL OR JSON_VALID(${t.diff})`),
  ],
);

/** Zweistufiger CSV-Import (A §3.6): validieren → ausdrücklich übernehmen. */
export const importJobs = mysqlTable(
  'import_jobs',
  {
    id: pk(),
    userId: ref('user_id')
      .notNull()
      .references(() => users.id),
    type: mysqlEnum('type', IMPORT_TYPES).notNull(),
    status: mysqlEnum('status', IMPORT_STATUSES).notNull(),
    filename: varchar('filename', { length: 255 }).notNull(),
    options: jsonText<Record<string, unknown>>('options'),
    stats: jsonText<Record<string, unknown>>('stats'),
    report: jsonText<unknown[]>('report'),
    /** Geparste Zeilen bis zum Commit, danach geleert. */
    payload: longtext('payload'),
    createdAt: ts('created_at').notNull().default(nowDefault),
    expiresAt: ts('expires_at').notNull(),
    committedAt: ts('committed_at'),
  },
  (t) => [
    index('import_jobs_user_idx').on(t.userId, t.createdAt),
    check('import_jobs_options_chk', sql`${t.options} IS NULL OR JSON_VALID(${t.options})`),
    check('import_jobs_stats_chk', sql`${t.stats} IS NULL OR JSON_VALID(${t.stats})`),
    check('import_jobs_report_chk', sql`${t.report} IS NULL OR JSON_VALID(${t.report})`),
  ],
);
