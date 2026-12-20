/**
 * Vertrag Authentifizierung (Plan B §1, mit Gesamtplan §3/§5):
 * - Lokale Konten sind immer verfügbar; das Erst-Konto ist ein lokaler Superadmin.
 * - Entra ID ist optional und jederzeit zu-/abschaltbar; nur der eigene Tenant.
 * - 2FA (TOTP) ist für alle optional; erzwingbar pro Kunde (`customers.require_2fa`)
 *   oder für Betreiber-Konten (`system_state.auth_policy.requireStaff2fa`), Standard aus.
 * - Eigene DB-Sessions; Rollen liegen in `role_assignments` (kein `roles`/`user_roles`).
 *
 * Pakete: B1 (Sessions, Login, Rate-Limit, CSRF), B2 (Entra), B3 (Mail, Einladung, Reset,
 * TOTP, API-Tokens, Step-up).
 */
import { z } from 'zod';
import type { Permission } from '../authz/permissions';
import type { Actor, Grant } from '../authz/types';
import { type Id, emailSchema, idSchema, isoDateTimeSchema, refSchema } from './common';
import {
  ENTRA_CLAIM_TYPES,
  IDENTITY_PROVIDERS,
  ROLES,
  type SessionAuthMethod,
  type SessionStage,
  type UserType,
} from './enums';
import { type Locale, scopeSchema } from './users';

// --- Auth-Kontext (B1 → A02) -----------------------------------------------------------

export const SESSION_COOKIE = '__Host-ipam_session';
/** In der Entwicklung ohne TLS ist das `__Host-`-Präfix nicht nutzbar. */
export const SESSION_COOKIE_DEV = 'ipam_session';
export const OIDC_STATE_COOKIE = '__Host-ipam_oidc';
export const OIDC_STATE_COOKIE_DEV = 'ipam_oidc';
export const API_TOKEN_PREFIX = 'ipam_pat_';

/**
 * Ergebnis der Authentifizierung eines Requests (Session-Cookie oder Bearer-Token).
 * `loadActor()` (A02) ergänzt daraus und aus `role_assignments` den `Actor`.
 */
export interface AuthContext {
  readonly userId: Id;
  readonly userType: UserType;
  /** Heimat-Mandant; `null` = Betreiber. */
  readonly customerId: Id | null;
  readonly displayName: string;
  readonly locale: Locale;
  readonly authMethod: SessionAuthMethod | 'api_token';
  /** `null` bei API-Tokens. */
  readonly sessionId: Id | null;
  /** Zweiter Faktor in dieser Session bestanden. */
  readonly mfa: boolean;
  readonly reauthAt: Date | null;
  /** Nur API-Token: erlaubte Rechte (leer = alle Rechte des Benutzers). */
  readonly tokenScopes: readonly Permission[] | null;
  readonly readOnlyToken: boolean;
  readonly requestId: string;
  readonly ip: string | null;
  /**
   * NUR Dev-Attrappe aus AP-00 (`IPAM_DEV_AUTH=1`, nie in Produktion): Grants ohne Datenbank.
   * B1 entfernt das Feld zusammen mit der Attrappe.
   */
  readonly devGrants?: readonly Grant[];
}

// --- Sessions (B1) ----------------------------------------------------------------------

export interface SessionInfo {
  id: Id;
  userId: Id;
  authMethod: SessionAuthMethod;
  stage: SessionStage;
  mfaAt: Date | null;
  reauthAt: Date | null;
  createdAt: Date;
  lastSeenAt: Date;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  ip: string | null;
  userAgent: string | null;
}

export const sessionDtoSchema = z.object({
  id: idSchema,
  authMethod: z.enum(['password', 'entra']),
  createdAt: isoDateTimeSchema,
  lastSeenAt: isoDateTimeSchema,
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  /** Die Session dieses Requests. */
  current: z.boolean(),
});
export type SessionDto = z.infer<typeof sessionDtoSchema>;

export interface CreateSessionInput {
  userId: Id;
  authMethod: SessionAuthMethod;
  /** `mfa_pending`: Passwort geprüft, zweiter Faktor steht aus. */
  stage: SessionStage;
  /** Zweiter Faktor bereits bestanden (z. B. Entra mit Conditional Access zählt nicht als TOTP). */
  mfa?: boolean;
  ip: string | null;
  userAgent: string | null;
}

export interface SessionService {
  /** Erzeugt Session + Token (32 Byte, base64url). In der DB steht nur SHA-256. */
  create(input: CreateSessionInput): Promise<{ token: string; session: SessionInfo }>;
  /** Prüft Token, Ablauf (idle/absolut), Benutzer- und Kundenstatus; verlängert `idle`. */
  validate(token: string): Promise<SessionInfo | null>;
  /** Neues Token für dieselbe Session (Login, 2FA-Abschluss, Passwortwechsel). */
  rotate(sessionId: Id): Promise<{ token: string; session: SessionInfo }>;
  /** `stage` → active, `mfa_at` und `reauth_at` setzen. */
  completeMfa(sessionId: Id): Promise<void>;
  /** Fehlversuch des zweiten Faktors zählen; ab 5 wird die Session verworfen (→ `false`). */
  registerMfaFailure(sessionId: Id): Promise<boolean>;
  /** `reauth_at = now` nach erfolgreicher Re-Authentifizierung. */
  markReauthenticated(sessionId: Id): Promise<void>;
  revoke(sessionId: Id): Promise<void>;
  /** Passwort-Reset, Deaktivierung, Kunde gesperrt, Rollenänderung. */
  revokeAllForUser(userId: Id, options?: { exceptSessionId?: Id }): Promise<number>;
  revokeAllForCustomer(customerId: Id): Promise<number>;
  listForUser(userId: Id, currentSessionId: Id | null): Promise<SessionDto[]>;
  /** Abgelaufene Sessions löschen (Scheduler). */
  purgeExpired(): Promise<number>;
}

// --- Login (B1) -------------------------------------------------------------------------

export const loginInputSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1).max(1024),
  /** Nur relative Pfade (kein Open Redirect). */
  returnTo: z.string().max(2048).optional(),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

export const secondFactorInputSchema = z.strictObject({
  /** 6-stelliger TOTP-Code oder Recovery-Code. */
  code: z.string().trim().min(6).max(32),
  returnTo: z.string().max(2048).optional(),
});
export type SecondFactorInput = z.infer<typeof secondFactorInputSchema>;

/** Nach außen gibt es bei Fehlschlag nur „Anmeldung fehlgeschlagen“ (keine Enumeration). */
export type LoginResult =
  | { status: 'ok'; redirectTo: string }
  | { status: 'mfa_required' }
  /** 2FA ist für dieses Konto erzwungen, aber noch nicht eingerichtet. */
  | { status: 'mfa_setup_required' }
  | { status: 'password_change_required' }
  | { status: 'failed'; retryAfterSeconds?: number };

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
  requestId: string;
}

export interface LoginService {
  loginWithPassword(input: LoginInput, meta: RequestMeta): Promise<LoginResult>;
  /** Zweiter Faktor für die Session im Zustand `mfa_pending`. */
  verifySecondFactor(input: SecondFactorInput, meta: RequestMeta): Promise<LoginResult>;
  /** Re-Authentifizierung (Step-up) für lokale Konten: Passwort (+ TOTP, falls eingerichtet). */
  reauthenticate(
    actor: Actor,
    input: { password: string; code?: string },
    meta: RequestMeta,
  ): Promise<{ ok: boolean }>;
  logout(meta: RequestMeta): Promise<void>;
  /** Welche Login-Wege zeigt die Login-Seite? Ohne Entra-Konfiguration nur lokal. */
  loginOptions(): Promise<{ local: true; entra: boolean }>;
}

// --- Passwörter (B1) --------------------------------------------------------------------

export const PASSWORD_MIN_LENGTH_DEFAULT = 12;
export const PASSWORD_MAX_LENGTH = 128;

export type PasswordPolicyIssue =
  'too_short' | 'too_long' | 'blocklisted' | 'contains_identity' | 'breached';

export interface PasswordService {
  /** Argon2id (m = 64 MiB, t = 3, p = 1); Parameter stehen im Hash. */
  hash(password: string): Promise<string>;
  /** Mit `hash = null` läuft ein Dummy-Verify (Timing). */
  verify(hash: string | null, password: string): Promise<boolean>;
  needsRehash(hash: string): boolean;
  /** 12–128 Zeichen, Sperrliste, Vergleich mit E-Mail/Name; optional HIBP. */
  checkPolicy(
    password: string,
    context: { email?: string; displayName?: string },
  ): Promise<PasswordPolicyIssue[]>;
}

// --- Konto-Lifecycle (B3) ---------------------------------------------------------------

export const setPasswordInputSchema = z.strictObject({
  token: z.string().min(20).max(256),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type SetPasswordInput = z.infer<typeof setPasswordInputSchema>;

export const changePasswordInputSchema = z.strictObject({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type ChangePasswordInput = z.infer<typeof changePasswordInputSchema>;

export const forgotPasswordInputSchema = z.strictObject({ email: emailSchema });

export interface InviteResult {
  /** Mail wurde versendet. */
  mailed: boolean;
  /** Nur ohne SMTP: Link zur einmaligen Anzeige beim Einladenden. */
  inviteLink: string | null;
  expiresAt: Date;
}

export interface AccountService {
  /** Einladung (7 Tage, einmalig). Auch für den ersten Admin aus `setup.sh` (Einmal-Link). */
  createInvite(userId: Id, createdBy: Id | null): Promise<InviteResult>;
  /** Token prüfen, ohne es zu verbrauchen (Seite `/invite/[token]`). */
  peekToken(
    token: string,
    type: 'invite' | 'password_reset',
  ): Promise<{ email: string; displayName: string } | null>;
  /** Passwort setzen, Konto aktivieren, Session erzeugen. */
  acceptInvite(input: SetPasswordInput, meta: RequestMeta): Promise<LoginResult>;
  /** Antwortet immer gleich (keine Enumeration); Token 30 min, einmalig. */
  requestPasswordReset(email: string, meta: RequestMeta): Promise<void>;
  /** Danach sind alle Sessions und offenen Tokens ungültig; Benachrichtigungsmail. Ersetzt 2FA nicht. */
  resetPassword(input: SetPasswordInput, meta: RequestMeta): Promise<void>;
  changePassword(actor: Actor, input: ChangePasswordInput): Promise<void>;
  /** Bestätigungslink an die neue Adresse. */
  requestEmailChange(actor: Actor, newEmail: string): Promise<void>;
  confirmEmailChange(token: string): Promise<void>;
}

// --- TOTP-2FA (B3) – optional -----------------------------------------------------------

export const RECOVERY_CODE_COUNT = 10;

export const totpCodeInputSchema = z.strictObject({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, { message: 'invalid_totp_code' }),
});

export const totpStatusDtoSchema = z.object({
  enabled: z.boolean(),
  confirmedAt: isoDateTimeSchema.nullable(),
  recoveryCodesLeft: z.number().int(),
  /** Für dieses Konto erzwungen (Kunde bzw. Betreiber-Richtlinie) – Deaktivieren nicht möglich. */
  required: z.boolean(),
});
export type TotpStatusDto = z.infer<typeof totpStatusDtoSchema>;

export interface TotpService {
  status(userId: Id): Promise<TotpStatusDto>;
  /** Erzwingt die Richtlinie 2FA für diesen Benutzer? (Standard: nein.) */
  isRequiredFor(user: { type: UserType; customerId: Id | null }): Promise<boolean>;
  /** Beginnt die Einrichtung; Secret wird verschlüsselt gespeichert, aber erst nach Bestätigung aktiv. */
  beginSetup(actor: Actor): Promise<{ otpauthUri: string; qrDataUrl: string; secret: string }>;
  /** Bestätigt mit dem ersten Code und liefert die Recovery-Codes (einmalige Anzeige). */
  confirmSetup(actor: Actor, code: string): Promise<{ recoveryCodes: string[] }>;
  /** Verlangt Re-Auth ≤ 5 min; abgelehnt, wenn 2FA erzwungen ist. */
  disable(actor: Actor): Promise<void>;
  regenerateRecoveryCodes(actor: Actor): Promise<{ recoveryCodes: string[] }>;
  /** Prüft TOTP-Code (mit Replay-Schutz) oder Recovery-Code. */
  verify(userId: Id, code: string): Promise<{ ok: boolean; usedRecoveryCode: boolean }>;
  /** Admin setzt 2FA eines Benutzers zurück (verlorenes Gerät). */
  adminReset(actor: Actor, userId: Id): Promise<void>;
}

// --- API-Tokens (B3) --------------------------------------------------------------------

export const API_TOKEN_MAX_DAYS = 365;

export const createApiTokenInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  /** Rechte-Namen; leer = alle Rechte des Benutzers (ohne token-gesperrte). */
  scopes: z.array(z.string()).max(64).default([]),
  readOnly: z.boolean().default(false),
  expiresInDays: z.number().int().min(1).max(API_TOKEN_MAX_DAYS).default(90),
});
export type CreateApiTokenInput = z.infer<typeof createApiTokenInputSchema>;

export const apiTokenDtoSchema = z.object({
  id: idSchema,
  name: z.string(),
  /** Sichtbares Präfix `ipam_pat_<tokenId>`. */
  prefix: z.string(),
  scopes: z.array(z.string()),
  readOnly: z.boolean(),
  expiresAt: isoDateTimeSchema,
  lastUsedAt: isoDateTimeSchema.nullable(),
  lastUsedIp: z.string().nullable(),
  revokedAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
});
export type ApiTokenDto = z.infer<typeof apiTokenDtoSchema>;

export interface ApiTokenService {
  list(actor: Actor): Promise<ApiTokenDto[]>;
  /** Verlangt Re-Auth ≤ 5 min. Der Klartext wird genau einmal zurückgegeben. */
  create(actor: Actor, input: CreateApiTokenInput): Promise<{ token: string; dto: ApiTokenDto }>;
  revoke(actor: Actor, id: Id): Promise<void>;
  /** Bearer-Token → Auth-Kontext; prüft Ablauf, Widerruf, Benutzer-/Kundenstatus, Rate-Limit. */
  authenticate(bearerToken: string, meta: RequestMeta): Promise<AuthContext | null>;
}

// --- Entra ID / OIDC (B2) – optional ----------------------------------------------------

export const entraProviderSettingsSchema = z.strictObject({
  /** Rollen aus `roles`-Claim (App-Rollen) und/oder `groups`-Claim lesen. */
  useAppRoles: z.boolean().default(true),
  useGroups: z.boolean().default(false),
  /** Rolle für Benutzer ohne gemappten Claim; `null` = kein Zugriff ohne Mapping. */
  jitDefaultRole: z.enum(ROLES).nullable().default(null),
  /** E-Mail-Domains, bei denen die Login-Seite direkt zu Entra leitet. */
  domainHints: z.array(z.string().trim().toLowerCase().max(255)).max(20).default([]),
});
export type EntraProviderSettings = z.infer<typeof entraProviderSettingsSchema>;

export const entraProviderInputSchema = z.strictObject({
  enabled: z.boolean(),
  tenantId: z.uuid(),
  clientId: z.uuid(),
  /** Leer lassen = bestehendes Secret behalten. */
  clientSecret: z.string().max(512).optional(),
  secretExpiresAt: isoDateTimeSchema.nullable().optional(),
  settings: entraProviderSettingsSchema,
});
export type EntraProviderInput = z.infer<typeof entraProviderInputSchema>;

export const entraProviderDtoSchema = z.object({
  configured: z.boolean(),
  enabled: z.boolean(),
  tenantId: z.string().nullable(),
  clientId: z.string().nullable(),
  hasClientSecret: z.boolean(),
  secretExpiresAt: isoDateTimeSchema.nullable(),
  /** In der App-Registrierung einzutragen: `<BASE_URL>/api/auth/entra/callback`. */
  redirectUri: z.string(),
  settings: entraProviderSettingsSchema,
});
export type EntraProviderDto = z.infer<typeof entraProviderDtoSchema>;

export const entraMappingInputSchema = z.strictObject({
  claimType: z.enum(ENTRA_CLAIM_TYPES),
  /** App-Rollen-Wert (z. B. `IPAM.NetAdmin`) bzw. Gruppen-Objekt-ID. */
  claimValue: z.string().trim().min(1).max(128),
  role: z.enum(ROLES),
  scope: scopeSchema,
});
export type EntraMappingInput = z.infer<typeof entraMappingInputSchema>;

export const entraMappingDtoSchema = entraMappingInputSchema.extend({
  id: idSchema,
  scopeLabel: z.string().nullable(),
});
export type EntraMappingDto = z.infer<typeof entraMappingDtoSchema>;

export type EntraCallbackResult =
  | { status: 'ok'; redirectTo: string }
  /** Kein gemappter Claim und keine JIT-Standardrolle. */
  | { status: 'no_access' }
  /** E-Mail gehört zu einem bestehenden Konto – kein Auto-Link (B §1.4). */
  | { status: 'account_exists' }
  | { status: 'disabled' }
  | { status: 'error'; code: string };

export interface EntraService {
  isEnabled(): Promise<boolean>;
  /**
   * E-Mail-Domains (klein geschrieben, ohne `@`), bei denen die Login-Seite direkt zu Entra
   * leitet (`auth_providers.settings.domainHints`). Ohne Akteur aufrufbar – die Login-Seite ist
   * öffentlich. Leer, wenn Entra nicht konfiguriert oder abgeschaltet ist.
   */
  domainHints(): Promise<string[]>;
  getProvider(actor: Actor): Promise<EntraProviderDto>;
  /** Recht `system.settings`; Secret wird verschlüsselt gespeichert. Abschalten jederzeit möglich. */
  saveProvider(actor: Actor, input: EntraProviderInput): Promise<EntraProviderDto>;
  listMappings(actor: Actor): Promise<EntraMappingDto[]>;
  createMapping(actor: Actor, input: EntraMappingInput): Promise<EntraMappingDto>;
  deleteMapping(actor: Actor, id: Id): Promise<void>;

  /** Auth-Code-Flow + PKCE: liefert Redirect-URL und den Inhalt des State-Cookies. */
  startLogin(options: {
    returnTo?: string;
    loginHint?: string;
    /** Step-up: `prompt=login&max_age=0`. */
    reauth?: boolean;
    /** Verknüpfung aus eingeloggter Session. */
    linkUserId?: Id;
  }): Promise<{ redirectUrl: string; stateCookie: string }>;
  /**
   * Prüft state/nonce/PKCE/Signatur/iss/aud/tid, Identität = (tid, oid). JIT-Provisioning,
   * Rollen-Sync (`role_assignments.source = 'entra_*'`), Session erzeugen.
   */
  handleCallback(
    params: URLSearchParams,
    stateCookie: string | undefined,
    meta: RequestMeta,
  ): Promise<EntraCallbackResult>;
  /** Verknüpfte Identität lösen (nur wenn ein lokales Passwort existiert). */
  unlinkIdentity(actor: Actor, provider: (typeof IDENTITY_PROVIDERS)[number]): Promise<void>;
}

// --- Rate-Limit (B1, B §1.7) ------------------------------------------------------------

export interface RateLimitRule {
  /** Eindeutiger Name, Teil des Bucket-Schlüssels. */
  name: string;
  limit: number;
  windowSeconds: number;
  /** Sperrdauer nach Überschreitung (Standard: bis Fensterende). */
  blockSeconds?: number;
}

export const RATE_LIMITS = {
  loginAccountIp: { name: 'login:account-ip', limit: 5, windowSeconds: 900 },
  loginAccount: { name: 'login:account', limit: 10, windowSeconds: 900, blockSeconds: 900 },
  loginIp: { name: 'login:ip', limit: 30, windowSeconds: 900 },
  resetAccount: { name: 'reset:account', limit: 3, windowSeconds: 3600 },
  resetIp: { name: 'reset:ip', limit: 10, windowSeconds: 3600 },
  apiToken: { name: 'api:token', limit: 600, windowSeconds: 60 },
  updateCheck: { name: 'update:check', limit: 1, windowSeconds: 60 },
  backupCreate: { name: 'backup:create', limit: 3, windowSeconds: 3600 },
} as const satisfies Record<string, RateLimitRule>;

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  /** Zählt einen Treffer (atomarer Upsert in `rate_limit_buckets`). */
  hit(rule: RateLimitRule, key: string): Promise<RateLimitResult>;
  /** Prüft ohne zu zählen. */
  peek(rule: RateLimitRule, key: string): Promise<RateLimitResult>;
  reset(rule: RateLimitRule, key: string): Promise<void>;
  purgeExpired(): Promise<number>;
}

// --- Mail (B3) --------------------------------------------------------------------------

export const MAIL_TEMPLATES = [
  'invite',
  'password_reset',
  'password_changed',
  'account_locked',
  'email_change',
  'email_changed_notice',
] as const;
export type MailTemplate = (typeof MAIL_TEMPLATES)[number];

export interface MailMessage {
  to: string;
  template: MailTemplate;
  locale: Locale;
  /** Platzhalter der Vorlage (Name, Link, Ablauf …). */
  data: Record<string, string>;
}

export interface Mailer {
  /** `false`, wenn `SMTP_HOST` fehlt – Einladungs-/Reset-Links werden dann dem Admin angezeigt. */
  isConfigured(): boolean;
  /** Versand über SMTP mit `SMTP_SECURITY = none | starttls | tls`. */
  send(message: MailMessage): Promise<void>;
  /** Verbindungstest für die Einstellungsseite. */
  verify(): Promise<{ ok: boolean; error?: string }>;
}

// --- Geheimnis-Verschlüsselung (B2/B3) --------------------------------------------------

/** AES-256-GCM mit Keyring (`APP_ENCRYPTION_KEY`), AAD = Datensatzbezug. */
export interface SecretBox {
  encrypt(plaintext: string, aad: string): { ciphertext: string; keyVersion: number };
  decrypt(ciphertext: string, aad: string, keyVersion: number): string;
}

// --- Konto-Seite `/account/security` ----------------------------------------------------

export const accountSecurityDtoSchema = z.object({
  email: z.string(),
  hasPassword: z.boolean(),
  passwordChangedAt: isoDateTimeSchema.nullable(),
  totp: totpStatusDtoSchema,
  sessions: z.array(sessionDtoSchema),
  identities: z.array(
    z.object({
      provider: z.enum(IDENTITY_PROVIDERS),
      emailAtLink: z.string().nullable(),
      linkedAt: isoDateTimeSchema,
    }),
  ),
  apiTokens: z.array(apiTokenDtoSchema),
  /** Entra ist aktiv – „Microsoft-Konto verknüpfen“ anbieten. */
  entraAvailable: z.boolean(),
  customer: refSchema.nullable(),
});
export type AccountSecurityDto = z.infer<typeof accountSecurityDtoSchema>;
