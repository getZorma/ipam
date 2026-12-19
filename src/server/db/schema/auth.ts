/** Authentifizierung (B §1.9): Identitäten, Sessions, Einmal-Tokens, TOTP, API-Tokens, Entra, Rate-Limit. */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  smallint,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import {
  AUTH_PROVIDER_TYPES,
  ENTRA_CLAIM_TYPES,
  IDENTITY_PROVIDERS,
  ROLES,
  SCOPE_TYPES,
  SESSION_AUTH_METHODS,
  SESSION_STAGES,
  USER_TOKEN_TYPES,
} from '../../contracts/enums';
import { auditCols, binary32, createdCols, jsonText, nowDefault, pk, ref, ts } from './_columns';
import { customers, sites } from './core';
import { users } from './users';

/** Externe Identitäten; Schlüssel ist (provider, tenant_id, subject) – nie die E-Mail (B §1.2). */
export const userIdentities = mysqlTable(
  'user_identities',
  {
    id: pk(),
    userId: ref('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: mysqlEnum('provider', IDENTITY_PROVIDERS).notNull(),
    /** Entra `tid`. */
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    /** Entra `oid`. */
    subject: varchar('subject', { length: 128 }).notNull(),
    emailAtLink: varchar('email_at_link', { length: 254 }),
    linkedAt: ts('linked_at').notNull().default(nowDefault),
    lastLoginAt: ts('last_login_at'),
  },
  (t) => [
    uniqueIndex('user_identities_subject_uq').on(t.provider, t.tenantId, t.subject),
    index('user_identities_user_idx').on(t.userId),
  ],
);

/**
 * DB-Sessions: Cookie trägt 32 Byte Zufall, gespeichert wird nur SHA-256.
 * `stage = 'mfa_pending'`: Passwort geprüft, zweiter Faktor steht aus – gilt nicht als angemeldet.
 */
export const sessions = mysqlTable(
  'sessions',
  {
    id: pk(),
    userId: ref('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: binary32('token_hash').notNull(),
    authMethod: mysqlEnum('auth_method', SESSION_AUTH_METHODS).notNull(),
    stage: mysqlEnum('stage', SESSION_STAGES).notNull().default('active'),
    /** Fehlversuche des zweiten Faktors in diesem Login-Vorgang (max. 5, B §1.7). */
    mfaAttempts: smallint('mfa_attempts', { unsigned: true }).notNull().default(0),
    /** Zeitpunkt des bestandenen zweiten Faktors; NULL = ohne 2FA angemeldet. */
    mfaAt: ts('mfa_at'),
    /** Letzte (Re-)Authentifizierung – Grundlage von `requireRecentAuth()`. */
    reauthAt: ts('reauth_at'),
    createdAt: ts('created_at').notNull().default(nowDefault),
    lastSeenAt: ts('last_seen_at').notNull().default(nowDefault),
    idleExpiresAt: ts('idle_expires_at').notNull(),
    absoluteExpiresAt: ts('absolute_expires_at').notNull(),
    ip: varchar('ip', { length: 45 }),
    userAgent: varchar('user_agent', { length: 255 }),
  },
  (t) => [
    uniqueIndex('sessions_token_uq').on(t.tokenHash),
    index('sessions_user_idx').on(t.userId),
    index('sessions_expiry_idx').on(t.absoluteExpiresAt),
  ],
);

/** Einmal-Tokens (Einladung, Passwort-Reset, E-Mail-Änderung); gespeichert wird nur der Hash. */
export const userTokens = mysqlTable(
  'user_tokens',
  {
    id: pk(),
    userId: ref('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: mysqlEnum('type', USER_TOKEN_TYPES).notNull(),
    tokenHash: binary32('token_hash').notNull(),
    payload: jsonText<Record<string, unknown>>('payload'),
    expiresAt: ts('expires_at').notNull(),
    usedAt: ts('used_at'),
    ...createdCols(),
  },
  (t) => [
    uniqueIndex('user_tokens_token_uq').on(t.tokenHash),
    index('user_tokens_user_idx').on(t.userId, t.type),
    check('user_tokens_payload_chk', sql`${t.payload} IS NULL OR JSON_VALID(${t.payload})`),
  ],
);

export const userTotp = mysqlTable('user_totp', {
  userId: ref('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  /** AES-256-GCM (Keyring `APP_ENCRYPTION_KEY`), Format siehe `src/server/auth/crypto`. */
  secretEnc: varchar('secret_enc', { length: 512 }).notNull(),
  keyVersion: int('key_version', { unsigned: true }).notNull().default(1),
  /** NULL = Einrichtung begonnen, aber noch nicht bestätigt. */
  confirmedAt: ts('confirmed_at'),
  /** Replay-Schutz. */
  lastUsedStep: bigint('last_used_step', { mode: 'number', unsigned: true }),
  createdAt: ts('created_at').notNull().default(nowDefault),
});

export const userRecoveryCodes = mysqlTable(
  'user_recovery_codes',
  {
    id: pk(),
    userId: ref('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: binary32('code_hash').notNull(),
    usedAt: ts('used_at'),
    createdAt: ts('created_at').notNull().default(nowDefault),
  },
  (t) => [index('user_recovery_codes_user_idx').on(t.userId)],
);

/**
 * API-Tokens im Format `ipam_pat_<tokenId>_<secret>`; gespeichert wird SHA-256 des Secrets.
 * Wirksame Rechte = Schnittmenge aus `scopes` und aktuellen Rechten des Benutzers.
 */
export const apiTokens = mysqlTable(
  'api_tokens',
  {
    id: pk(),
    userId: ref('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    /** Öffentlicher Teil (sichtbares Präfix). */
    tokenId: varchar('token_id', { length: 32 }).notNull(),
    tokenHash: binary32('token_hash').notNull(),
    /** Rechte-Namen (`Permission[]`); leer = alle Rechte des Benutzers (außer token-gesperrten). */
    scopes: jsonText<string[]>('scopes').notNull(),
    readOnly: boolean('read_only').notNull().default(false),
    expiresAt: ts('expires_at').notNull(),
    lastUsedAt: ts('last_used_at'),
    lastUsedIp: varchar('last_used_ip', { length: 45 }),
    revokedAt: ts('revoked_at'),
    createdAt: ts('created_at').notNull().default(nowDefault),
  },
  (t) => [
    uniqueIndex('api_tokens_token_id_uq').on(t.tokenId),
    index('api_tokens_user_idx').on(t.userId),
    check('api_tokens_scopes_chk', sql`JSON_VALID(${t.scopes})`),
  ],
);

/** Login-Anbieter. v1: höchstens eine Zeile `entra` (nur eigener Tenant, optional). */
export const authProviders = mysqlTable(
  'auth_providers',
  {
    id: pk(),
    type: mysqlEnum('type', AUTH_PROVIDER_TYPES).notNull(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    clientId: varchar('client_id', { length: 64 }).notNull(),
    clientSecretEnc: varchar('client_secret_enc', { length: 1024 }),
    keyVersion: int('key_version', { unsigned: true }).notNull().default(1),
    secretExpiresAt: ts('secret_expires_at'),
    enabled: boolean('enabled').notNull().default(false),
    /** Siehe `entraProviderSettingsSchema` in den Verträgen. */
    settings: jsonText<Record<string, unknown>>('settings').notNull(),
    ...auditCols(),
  },
  (t) => [
    uniqueIndex('auth_providers_type_uq').on(t.type),
    check('auth_providers_settings_chk', sql`JSON_VALID(${t.settings})`),
  ],
);

/** Entra-Claim (App-Rolle oder Gruppe) → Rollenname + Scope (Gesamtplan §3). */
export const entraRoleMappings = mysqlTable(
  'entra_role_mappings',
  {
    id: pk(),
    claimType: mysqlEnum('claim_type', ENTRA_CLAIM_TYPES).notNull(),
    claimValue: varchar('claim_value', { length: 128 }).notNull(),
    role: mysqlEnum('role', ROLES).notNull(),
    scopeType: mysqlEnum('scope_type', SCOPE_TYPES).notNull().default('global'),
    siteId: ref('site_id').references(() => sites.id, { onDelete: 'cascade' }),
    customerId: ref('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    scopeKey: bigint('scope_key', { mode: 'number', unsigned: true }).generatedAlwaysAs(
      sql`(COALESCE(\`site_id\`, \`customer_id\`, 0))`,
      { mode: 'stored' },
    ),
    ...auditCols(),
  },
  (t) => [
    uniqueIndex('entra_role_mappings_uq').on(
      t.claimType,
      t.claimValue,
      t.role,
      t.scopeType,
      t.scopeKey,
    ),
    check(
      'entra_role_mappings_scope_chk',
      sql`(${t.scopeType} = 'global' AND ${t.siteId} IS NULL AND ${t.customerId} IS NULL) OR (${t.scopeType} = 'site' AND ${t.siteId} IS NOT NULL AND ${t.customerId} IS NULL) OR (${t.scopeType} = 'customer' AND ${t.customerId} IS NOT NULL AND ${t.siteId} IS NULL)`,
    ),
  ],
);

/** Zähler für Brute-Force-Schutz (atomar per Upsert, B §1.7). */
export const rateLimitBuckets = mysqlTable(
  'rate_limit_buckets',
  {
    /** SHA-256 über `<regel>:<schlüssel>`. */
    keyHash: binary32('key_hash').primaryKey(),
    windowStart: ts('window_start').notNull(),
    count: int('count', { unsigned: true }).notNull().default(0),
    blockedUntil: ts('blocked_until'),
  },
  (t) => [index('rate_limit_buckets_window_idx').on(t.windowStart)],
);
