/**
 * Entra ID / OIDC (Plan B §1.2, §1.4; Gesamtplan §3/§5) – Besitzer AP-B2.
 *
 * - **Optional:** Ohne Konfiguration oder deaktiviert gibt es keinen Entra-Login; der lokale
 *   Login bleibt unverändert. Abschalten ist jederzeit möglich.
 * - **Nur der eigene Tenant:** Issuer fest, `tid` muss dem konfigurierten Tenant entsprechen.
 * - **Identität = (tid, oid)**, nie die E-Mail. Bestehendes Konto mit gleicher E-Mail wird nur
 *   verknüpft, wenn ein Admin es vorgemerkt hat (`entra_link_pending`) oder der Benutzer es aus
 *   einer eingeloggten Session (mit Step-up) selbst verknüpft – sonst `account_exists`.
 * - **Rollen-Sync je Login:** `role_assignments` mit `source = 'entra_*'` werden neu gesetzt;
 *   manuelle Rollen bleiben. Kundenkonten erben nie Betreiberrollen (`isValidRoleScope`).
 * - **JIT-Provisioning:** Erster Login legt Benutzer + Identität an, wenn ein Mapping greift
 *   oder eine JIT-Standardrolle konfiguriert ist; sonst `no_access` + Audit `auth.entra.denied`.
 * - **Step-up:** `prompt=login&max_age=0`, Prüfung von `auth_time`.
 * - Client-Secret nur verschlüsselt (`secretBox`).
 */
import 'server-only';
import { randomUUID } from 'node:crypto';
import { audit } from '../audit';
import { systemActor } from '../authz/actor';
import { requirePermission } from '../authz/can';
import { isValidRoleScope } from '../authz/roles';
import type { Actor } from '../authz/types';
import { getEnv } from '../config/env';
import {
  type EntraCallbackResult,
  type EntraMappingDto,
  type EntraProviderDto,
  type EntraProviderSettings,
  type EntraService,
  type RequestMeta,
  entraProviderSettingsSchema,
} from '../contracts/auth';
import type { Role } from '../contracts/enums';
import { withTx } from '../db/tx';
import { isDuplicateEntry } from '../db/errors';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UpstreamUnavailableError,
  ValidationError,
} from '../errors';
import { logger } from '../log';
import {
  type AuthProviderRow,
  findAuthProvider,
  insertAuthProvider,
  lockAuthProvider,
  updateAuthProvider,
} from '../repo/auth/auth-provider-repo';
import {
  type EntraMappingRow,
  deleteEntraMapping,
  findEntraMapping,
  findEntraMappingsForClaims,
  insertEntraMapping,
  listEntraMappings,
  scopeTargetExists,
} from '../repo/auth/entra-mapping-repo';
import {
  type AuthUserRow,
  countLocalSuperadmins,
  deleteIdentities,
  findAuthUserById,
  findIdentity,
  findLiveUserByEmail,
  insertEntraUser,
  insertIdentity,
  isEmailTaken,
  isLoginAllowed,
  listIdentitiesForUser,
  listRoleAssignments,
  replaceEntraRoles,
  touchIdentityLogin,
  updateUserAfterEntraLogin,
} from '../repo/auth/identity-repo';
import { readDb } from '../repo/base';
import { requireRecentAuth } from './context';
import { safeReturnTo } from './csrf';
import { userAuditActor } from './entra/audit-actor';
import { setSessionCookie } from './entra/cookies';
import { currentSession } from './entra/current-session';
import { claimList, computeEntraAccess, isValidJitDefaultRole } from './entra/grants';
import {
  entraIssuer,
  entraRedirectUri,
  getOidcConfiguration,
  oidc,
  resetOidcConfigCache,
} from './entra/oidc';
import { type OidcState, openState, sealState } from './entra/state';
import { secretBox } from './secret-box';
import { sessionService } from './session-service';

/** Step-up für Konfigurationsänderungen und Verknüpfen/Lösen (B §1.1). */
const REAUTH_MINUTES = 5;
/** Toleranz für `auth_time` gegenüber dem Start des Step-up-Flows. */
const AUTH_TIME_SKEW_MS = 60_000;

const secretAad = (row: { type: string }) => `auth_provider:${row.type}:client_secret`;

const iso = (value: Date | null) => (value ? value.toISOString() : null);

function parseSettings(raw: unknown): EntraProviderSettings {
  const parsed = entraProviderSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : entraProviderSettingsSchema.parse({});
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  // Gast-UPNs (`…#ext#@tenant.onmicrosoft.com`) sind keine Mail-Adressen.
  if (email.includes('#ext#')) return null;
  return /^[^\s@]+@[^\s@]+$/.test(email) && email.length <= 254 ? email : null;
}

/** Domains klein, ohne führendes `@`, ohne Dubletten; Einträge, die keine Domain sind, entfallen. */
export function normalizeDomainHints(hints: readonly string[]): string[] {
  const domains = hints
    .map((hint) => hint.trim().toLowerCase().replace(/^@/, ''))
    .filter((domain) =>
      /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain),
    );
  return [...new Set(domains)];
}

function assertInteractiveStaff(actor: Actor): void {
  if (actor.authMethod === 'api_token') throw new ForbiddenError();
  requirePermission(actor, 'system.settings');
}

// --- Konfiguration ----------------------------------------------------------------------

interface ActiveProvider {
  row: AuthProviderRow;
  clientSecret: string;
  settings: EntraProviderSettings;
}

/**
 * Erstbefüllung aus der Umgebung (`ENTRA_*`, gesetzt von `setup.sh`): nur wenn noch keine
 * Zeile existiert. Danach gilt ausschließlich die Konfiguration unter `/admin/auth`.
 */
async function ensureProviderFromEnv(): Promise<void> {
  const env = getEnv();
  if (!env.ENTRA_TENANT_ID || !env.ENTRA_CLIENT_ID || !env.ENTRA_CLIENT_SECRET) return;
  if (await findAuthProvider(readDb(), 'entra')) return;
  const jitRole = env.ENTRA_JIT_DEFAULT_ROLE as Role | undefined;
  const settings = entraProviderSettingsSchema.parse({
    jitDefaultRole: jitRole && isValidJitDefaultRole(jitRole) ? jitRole : null,
    domainHints: (env.ENTRA_DOMAIN_HINTS ?? '')
      .split(',')
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean),
  });
  const secret = secretBox.encrypt(env.ENTRA_CLIENT_SECRET, secretAad({ type: 'entra' }));
  try {
    await withTx(async (tx) => {
      if (await lockAuthProvider(tx, 'entra')) return;
      const id = await insertAuthProvider(
        tx,
        'entra',
        {
          tenantId: env.ENTRA_TENANT_ID!,
          clientId: env.ENTRA_CLIENT_ID!,
          clientSecretEnc: secret.ciphertext,
          keyVersion: secret.keyVersion,
          secretExpiresAt: null,
          enabled: true,
          settings,
        },
        null,
      );
      await audit.record(tx, systemActor('Entra-Erstbefüllung aus der Umgebung'), {
        action: 'auth.provider.changed',
        entityType: 'auth_provider',
        entityId: id,
        entityLabel: 'entra',
        diff: { source: 'env', enabled: [null, true], tenantId: [null, env.ENTRA_TENANT_ID] },
      });
    });
  } catch (error) {
    // Paralleler Erststart: die andere Instanz war schneller.
    if (!isDuplicateEntry(error)) throw error;
  }
}

async function loadActiveProvider(): Promise<ActiveProvider | null> {
  await ensureProviderFromEnv();
  const row = await findAuthProvider(readDb(), 'entra');
  if (!row || !row.enabled || !row.clientSecretEnc) return null;
  return {
    row,
    clientSecret: secretBox.decrypt(row.clientSecretEnc, secretAad(row), row.keyVersion),
    settings: parseSettings(row.settings),
  };
}

function toProviderDto(row: AuthProviderRow | null): EntraProviderDto {
  const env = getEnv();
  return {
    configured: row !== null,
    enabled: row?.enabled ?? false,
    tenantId: row?.tenantId ?? env.ENTRA_TENANT_ID ?? null,
    clientId: row?.clientId ?? env.ENTRA_CLIENT_ID ?? null,
    hasClientSecret: !!row?.clientSecretEnc,
    secretExpiresAt: iso(row?.secretExpiresAt ?? null),
    redirectUri: entraRedirectUri(),
    settings: parseSettings(row?.settings),
  };
}

function toMappingDto(row: EntraMappingRow): EntraMappingDto {
  return {
    id: row.id,
    claimType: row.claimType,
    claimValue: row.claimValue,
    role: row.role,
    scope:
      row.scopeType === 'site'
        ? { type: 'site', siteId: row.siteId! }
        : row.scopeType === 'customer'
          ? { type: 'customer', customerId: row.customerId! }
          : { type: 'global' },
    scopeLabel: row.scopeLabel,
  };
}

// --- Callback-Teile ---------------------------------------------------------------------

type Claims = Record<string, unknown>;

interface VerifiedLogin {
  provider: ActiveProvider;
  state: OidcState;
  claims: Claims;
  tenantId: string;
  oid: string;
  email: string | null;
  displayName: string;
}

const deniedActor = (label: string, meta: RequestMeta) =>
  ({
    kind: 'anonymous',
    label: label.slice(0, 200),
    ip: meta.ip,
    requestId: meta.requestId,
  }) as const;

async function auditDenied(
  meta: RequestMeta,
  login: Pick<VerifiedLogin, 'email' | 'oid' | 'tenantId'>,
  reason: string,
  userId: number | null = null,
): Promise<void> {
  await withTx((tx) =>
    audit.record(tx, deniedActor(login.email ?? login.oid, meta), {
      action: 'auth.entra.denied',
      entityType: 'user',
      entityId: userId,
      entityLabel: login.email,
      diff: { reason, tenantId: login.tenantId, oid: login.oid },
    }),
  );
}

async function verifyCallback(
  params: URLSearchParams,
  stateCookie: string | undefined,
): Promise<VerifiedLogin | EntraCallbackResult> {
  const provider = await loadActiveProvider();
  if (!provider) return { status: 'disabled' };
  const state = openState(stateCookie);
  if (!state) return { status: 'error', code: 'invalid_state' };

  const idpError = params.get('error');
  if (idpError) {
    logger.info(
      { error: idpError, description: params.get('error_description')?.slice(0, 300) },
      'Entra: Fehler vom Identitätsanbieter',
    );
    return { status: 'error', code: idpError === 'access_denied' ? 'access_denied' : 'idp_error' };
  }

  let claims: Claims;
  try {
    const config = await getOidcConfiguration({
      tenantId: provider.row.tenantId,
      clientId: provider.row.clientId,
      clientSecret: provider.clientSecret,
    });
    const currentUrl = new URL(entraRedirectUri());
    currentUrl.search = params.toString();
    const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
      pkceCodeVerifier: state.verifier,
      expectedState: state.state,
      expectedNonce: state.nonce,
      idTokenExpected: true,
    });
    claims = (tokens.claims() ?? {}) as Claims;
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? { name: error.name, message: error.message } : error },
      'Entra: Token-Prüfung fehlgeschlagen',
    );
    return { status: 'error', code: 'oidc_failed' };
  }

  const tenantId = typeof claims.tid === 'string' ? claims.tid : '';
  const oid = typeof claims.oid === 'string' ? claims.oid : '';
  // Nur der eigene Tenant (Gäste im eigenen Tenant tragen dessen `tid`).
  if (tenantId.toLowerCase() !== provider.row.tenantId.toLowerCase()) {
    logger.warn({ tid: tenantId }, 'Entra: fremder Tenant abgewiesen');
    return { status: 'error', code: 'tenant_mismatch' };
  }
  if (!oid || oid.length > 128) return { status: 'error', code: 'missing_oid' };

  const email = normalizeEmail(claims.email) ?? normalizeEmail(claims.preferred_username);
  const name = typeof claims.name === 'string' ? claims.name.trim().slice(0, 200) : '';
  return {
    provider,
    state,
    claims,
    tenantId: provider.row.tenantId,
    oid,
    email,
    displayName: name || email || oid,
  };
}

async function handleReauth(login: VerifiedLogin): Promise<EntraCallbackResult> {
  const session = await currentSession();
  if (!session?.sessionId) return { status: 'error', code: 'reauth_no_session' };
  const found = await findIdentity(readDb(), 'entra', login.tenantId, login.oid);
  if (!found || found.user.id !== session.userId) {
    return { status: 'error', code: 'reauth_identity_mismatch' };
  }
  const authTime = login.claims.auth_time;
  if (typeof authTime !== 'number' || authTime * 1000 < login.state.startedAt - AUTH_TIME_SKEW_MS) {
    return { status: 'error', code: 'reauth_stale' };
  }
  await sessionService.markReauthenticated(session.sessionId);
  return { status: 'ok', redirectTo: safeReturnTo(login.state.returnTo, '/account/security') };
}

async function handleLink(login: VerifiedLogin, meta: RequestMeta): Promise<EntraCallbackResult> {
  const session = await currentSession();
  if (!session || session.userId !== login.state.linkUserId) {
    return { status: 'error', code: 'link_session_mismatch' };
  }
  const found = await findIdentity(readDb(), 'entra', login.tenantId, login.oid);
  if (found) {
    return found.user.id === session.userId
      ? { status: 'ok', redirectTo: '/account/security?linked=1' }
      : { status: 'error', code: 'link_identity_in_use' };
  }
  const existing = await listIdentitiesForUser(readDb(), session.userId);
  if (existing.some((identity) => identity.provider === 'entra')) {
    return { status: 'error', code: 'link_already_linked' };
  }
  try {
    await withTx(async (tx) => {
      const identityId = await insertIdentity(tx, {
        userId: session.userId,
        provider: 'entra',
        tenantId: login.tenantId,
        subject: login.oid,
        emailAtLink: login.email,
      });
      await audit.record(tx, session.actor, {
        action: 'auth.identity.linked',
        entityType: 'user',
        entityId: session.userId,
        entityLabel: session.actor.displayName,
        customerId: session.actor.customerId,
        diff: { provider: 'entra', identityId, via: 'self', emailAtLink: login.email },
      });
    });
  } catch (error) {
    if (isDuplicateEntry(error)) return { status: 'error', code: 'link_identity_in_use' };
    throw error;
  }
  logger.info({ userId: session.userId, requestId: meta.requestId }, 'Entra-Identität verknüpft');
  return { status: 'ok', redirectTo: '/account/security?linked=1' };
}

/** Ermittelt bzw. legt das Konto an. Liefert ein Ergebnis, wenn der Login hier endet. */
async function resolveUser(
  login: VerifiedLogin,
  mappings: EntraMappingRow[],
  meta: RequestMeta,
): Promise<{ user: AuthUserRow; identityId: number } | EntraCallbackResult> {
  const found = await findIdentity(readDb(), 'entra', login.tenantId, login.oid);
  if (found) return { user: found.user, identityId: found.identity.id };

  const byEmail = login.email ? await findLiveUserByEmail(readDb(), login.email) : null;
  if (byEmail) {
    // Nie automatisch per E-Mail verknüpfen (B §1.4) – nur bei Vormerkung durch einen Admin.
    if (!byEmail.entraLinkPending) {
      await auditDenied(meta, login, 'account_exists', byEmail.id);
      return { status: 'account_exists' };
    }
    if (!isLoginAllowed(byEmail)) {
      await auditDenied(meta, login, 'account_disabled', byEmail.id);
      return { status: 'disabled' };
    }
    const identityId = await withTx(async (tx) => {
      const id = await insertIdentity(tx, {
        userId: byEmail.id,
        provider: 'entra',
        tenantId: login.tenantId,
        subject: login.oid,
        emailAtLink: login.email,
      });
      await audit.record(tx, userAuditActor(byEmail, meta, 'entra'), {
        action: 'auth.identity.linked',
        entityType: 'user',
        entityId: byEmail.id,
        entityLabel: byEmail.email,
        customerId: byEmail.customerId,
        diff: { provider: 'entra', identityId: id, via: 'admin_pending' },
      });
      return id;
    });
    return { user: byEmail, identityId };
  }

  // JIT-Provisioning
  const access = computeEntraAccess(mappings, login.provider.settings.jitDefaultRole, null);
  if (!access || access.grants.length === 0 || !login.email) {
    await auditDenied(meta, login, login.email ? 'no_mapping' : 'no_email');
    return { status: 'no_access' };
  }
  const email = login.email;
  const created = await withTx(async (tx) => {
    const userId = await insertEntraUser(tx, {
      type: access.userType,
      customerId: access.customerId,
      email,
      displayName: login.displayName,
    });
    const identityId = await insertIdentity(tx, {
      userId,
      provider: 'entra',
      tenantId: login.tenantId,
      subject: login.oid,
      emailAtLink: email,
    });
    const user = (await findAuthUserById(tx, userId))!;
    await audit.record(tx, userAuditActor(user, meta, 'entra'), {
      action: 'user.create',
      entityType: 'user',
      entityId: userId,
      entityLabel: email,
      customerId: access.customerId,
      diff: { via: 'entra_jit', type: access.userType, identityId },
    });
    return { user, identityId };
  });
  return created;
}

async function handleLogin(login: VerifiedLogin, meta: RequestMeta): Promise<EntraCallbackResult> {
  const { settings } = login.provider;
  const appRoles = settings.useAppRoles ? claimList(login.claims.roles) : [];
  const groups = settings.useGroups ? claimList(login.claims.groups) : [];
  if (settings.useGroups && !login.claims.groups && login.claims._claim_names) {
    // Gruppen-Overage (> ~200 Gruppen): ohne Graph-Abfrage nicht auswertbar.
    logger.warn({ oid: login.oid }, 'Entra: groups-Claim fehlt (Overage) – nur App-Rollen');
  }
  const mappings = await findEntraMappingsForClaims(readDb(), { appRoles, groups });

  const resolved = await resolveUser(login, mappings, meta);
  if ('status' in resolved) return resolved;
  const { user, identityId } = resolved;

  if (!isLoginAllowed(user)) {
    await auditDenied(meta, login, 'account_disabled', user.id);
    return { status: 'disabled' };
  }

  const access = computeEntraAccess(mappings, settings.jitDefaultRole, {
    type: user.type,
    customerId: user.customerId,
  })!;
  // E-Mail nur für Konten ohne lokales Passwort übernehmen (sonst ginge der Reset-Link an eine
  // von Entra gelieferte, nicht verifizierte Adresse) – und nur, wenn sie frei ist.
  const newEmail =
    login.email && login.email !== user.email && !user.hasPassword ? login.email : undefined;
  const emailFree = newEmail ? !(await isEmailTaken(readDb(), newEmail, user.id)) : false;
  const now = new Date();
  const actor = userAuditActor(user, meta, 'entra');

  const hasRoles = await withTx(async (tx) => {
    await replaceEntraRoles(tx, user.id, access.grants);
    const roles = (await listRoleAssignments(tx, user.id)).filter((g) =>
      isValidRoleScope(user.type, g.role, g.scope.type),
    );
    if (roles.length === 0) {
      await audit.record(tx, deniedActor(login.email ?? login.oid, meta), {
        action: 'auth.entra.denied',
        entityType: 'user',
        entityId: user.id,
        entityLabel: user.email,
        customerId: user.customerId,
        diff: { reason: 'no_roles', tenantId: login.tenantId, oid: login.oid },
      });
      return false;
    }
    await updateUserAfterEntraLogin(tx, user.id, {
      displayName: login.displayName,
      email: emailFree ? newEmail : undefined,
      now,
    });
    await touchIdentityLogin(tx, identityId, now);
    await audit.record(tx, actor, {
      action: 'auth.login.success',
      entityType: 'user',
      entityId: user.id,
      entityLabel: user.email,
      customerId: user.customerId,
      diff: {
        method: 'entra',
        roles: access.grants.map((g) => `${g.role}@${g.scope.type}`),
      },
    });
    return true;
  });
  if (!hasRoles) return { status: 'no_access' };

  const { token, session } = await sessionService.create({
    userId: user.id,
    authMethod: 'entra',
    stage: 'active',
    mfa: false,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  await setSessionCookie(token, session.absoluteExpiresAt);
  return {
    status: 'ok',
    redirectTo: safeReturnTo(login.state.returnTo, user.type === 'customer' ? '/portal' : '/'),
  };
}

// --- Service ----------------------------------------------------------------------------

export const entraService: EntraService = {
  async isEnabled() {
    try {
      return (await loadActiveProvider()) !== null;
    } catch (error) {
      // Lokaler Login muss immer funktionieren – ein defekter Entra-Eintrag blendet nur den Button aus.
      logger.error({ err: error }, 'Entra: Konfiguration nicht lesbar');
      return false;
    }
  },

  async domainHints() {
    try {
      await ensureProviderFromEnv();
      const row = await findAuthProvider(readDb(), 'entra');
      // Wie `isEnabled()`: ohne aktive, vollständige Konfiguration gibt es keine Weiterleitung.
      if (!row || !row.enabled || !row.clientSecretEnc) return [];
      return normalizeDomainHints(parseSettings(row.settings).domainHints);
    } catch (error) {
      // Lokaler Login muss immer funktionieren – ohne lesbare Konfiguration keine Weiterleitung.
      logger.error({ err: error }, 'Entra: Domain-Hinweise nicht lesbar');
      return [];
    }
  },

  async getProvider(actor) {
    assertInteractiveStaff(actor);
    await ensureProviderFromEnv();
    return toProviderDto(await findAuthProvider(readDb(), 'entra'));
  },

  async saveProvider(actor, input) {
    assertInteractiveStaff(actor);
    requireRecentAuth(actor, REAUTH_MINUTES);

    const settings = entraProviderSettingsSchema.parse(input.settings);
    if (settings.jitDefaultRole && !isValidJitDefaultRole(settings.jitDefaultRole)) {
      throw new ValidationError([
        {
          path: 'settings.jitDefaultRole',
          code: 'invalid_role_scope',
          message: 'Nur Betreiberrollen mit globalem Scope',
        },
      ]);
    }
    const newSecret = input.clientSecret?.trim() ? input.clientSecret.trim() : null;
    const tenantId = input.tenantId.toLowerCase();
    const clientId = input.clientId.toLowerCase();

    if (input.enabled) {
      // Notfallzugang: mindestens ein lokaler Superadmin muss bestehen bleiben (Gesamtplan §3).
      if ((await countLocalSuperadmins(readDb())) < 1) throw new ConflictError('last_superadmin');
      const existing = await findAuthProvider(readDb(), 'entra');
      const secret =
        newSecret ??
        (existing?.clientSecretEnc
          ? secretBox.decrypt(existing.clientSecretEnc, secretAad(existing), existing.keyVersion)
          : null);
      if (!secret) {
        throw new ValidationError([
          { path: 'clientSecret', code: 'required', message: 'Client-Secret fehlt' },
        ]);
      }
      // Discovery vorab prüfen, damit ein Tippfehler im Tenant nicht erst beim Login auffällt.
      try {
        resetOidcConfigCache();
        await getOidcConfiguration({ tenantId, clientId, clientSecret: secret });
      } catch (error) {
        logger.warn(
          { err: error, issuer: entraIssuer(tenantId) },
          'Entra: Discovery fehlgeschlagen',
        );
        throw new UpstreamUnavailableError({ detail: 'entra_discovery_failed', cause: error });
      }
    }

    const encrypted = newSecret ? secretBox.encrypt(newSecret, secretAad({ type: 'entra' })) : null;
    const secretExpiresAt =
      input.secretExpiresAt === undefined
        ? undefined
        : input.secretExpiresAt === null
          ? null
          : new Date(input.secretExpiresAt);

    await withTx(async (tx) => {
      const before = await lockAuthProvider(tx, 'entra');
      const values = {
        tenantId,
        clientId,
        clientSecretEnc: encrypted?.ciphertext ?? before?.clientSecretEnc ?? null,
        keyVersion: encrypted?.keyVersion ?? before?.keyVersion ?? 1,
        secretExpiresAt:
          secretExpiresAt === undefined ? (before?.secretExpiresAt ?? null) : secretExpiresAt,
        enabled: input.enabled,
        settings,
      };
      const id = before
        ? (await updateAuthProvider(tx, before.id, values, actor.userId), before.id)
        : await insertAuthProvider(tx, 'entra', values, actor.userId);
      const diff = audit.diff(
        before
          ? {
              enabled: before.enabled,
              tenantId: before.tenantId,
              clientId: before.clientId,
              secretExpiresAt: iso(before.secretExpiresAt),
              settings: parseSettings(before.settings),
            }
          : {},
        {
          enabled: values.enabled,
          tenantId,
          clientId,
          secretExpiresAt: iso(values.secretExpiresAt),
          settings,
        },
      );
      await audit.record(tx, actor, {
        action: 'auth.provider.changed',
        entityType: 'auth_provider',
        entityId: id,
        entityLabel: 'entra',
        // Das Secret selbst erscheint nie im Audit – nur, dass es geändert wurde.
        diff: { ...diff, ...(encrypted ? { clientSecretChanged: true } : {}) },
      });
    });
    resetOidcConfigCache();
    return toProviderDto(await findAuthProvider(readDb(), 'entra'));
  },

  async listMappings(actor) {
    assertInteractiveStaff(actor);
    return (await listEntraMappings(readDb())).map(toMappingDto);
  },

  async createMapping(actor, input) {
    assertInteractiveStaff(actor);
    requireRecentAuth(actor, REAUTH_MINUTES);
    const scopeType = input.scope.type;
    if (
      !isValidRoleScope('staff', input.role, scopeType) &&
      !isValidRoleScope('customer', input.role, scopeType)
    ) {
      throw new ConflictError('invalid_role_scope');
    }
    if (input.scope.type !== 'global') {
      const target =
        input.scope.type === 'site'
          ? { type: 'site' as const, id: input.scope.siteId }
          : { type: 'customer' as const, id: input.scope.customerId };
      if (!(await scopeTargetExists(readDb(), target))) throw new NotFoundError(target.type);
    }
    const values = {
      claimType: input.claimType,
      claimValue: input.claimValue,
      role: input.role,
      scopeType,
      siteId: input.scope.type === 'site' ? input.scope.siteId : null,
      customerId: input.scope.type === 'customer' ? input.scope.customerId : null,
    };
    let id: number;
    try {
      id = await withTx(async (tx) => {
        const newId = await insertEntraMapping(tx, values, actor.userId);
        await audit.record(tx, actor, {
          action: 'auth.mapping.changed',
          entityType: 'entra_mapping',
          entityId: newId,
          entityLabel: `${input.claimType}:${input.claimValue}`,
          siteId: values.siteId,
          customerId: values.customerId,
          diff: { op: 'create', ...values },
        });
        return newId;
      });
    } catch (error) {
      if (isDuplicateEntry(error)) throw new ConflictError('duplicate', { cause: error });
      throw error;
    }
    return toMappingDto((await findEntraMapping(readDb(), id))!);
  },

  async deleteMapping(actor, id) {
    assertInteractiveStaff(actor);
    requireRecentAuth(actor, REAUTH_MINUTES);
    const row = await findEntraMapping(readDb(), id);
    if (!row) throw new NotFoundError('entra_mapping');
    await withTx(async (tx) => {
      if (!(await deleteEntraMapping(tx, id))) throw new NotFoundError('entra_mapping');
      await audit.record(tx, actor, {
        action: 'auth.mapping.changed',
        entityType: 'entra_mapping',
        entityId: id,
        entityLabel: `${row.claimType}:${row.claimValue}`,
        siteId: row.siteId,
        customerId: row.customerId,
        diff: {
          op: 'delete',
          snapshot: { claimType: row.claimType, claimValue: row.claimValue, role: row.role },
        },
      });
    });
  },

  async startLogin(options) {
    const provider = await loadActiveProvider();
    if (!provider) throw new NotFoundError('auth_provider');
    const config = await getOidcConfiguration({
      tenantId: provider.row.tenantId,
      clientId: provider.row.clientId,
      clientSecret: provider.clientSecret,
    });
    const verifier = oidc.randomPKCECodeVerifier();
    const state: OidcState = {
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      verifier,
      returnTo: options.returnTo ? safeReturnTo(options.returnTo) : null,
      mode: options.reauth ? 'reauth' : options.linkUserId ? 'link' : 'login',
      linkUserId: options.reauth ? null : (options.linkUserId ?? null),
      startedAt: Date.now(),
    };
    const params: Record<string, string> = {
      redirect_uri: entraRedirectUri(),
      response_type: 'code',
      response_mode: 'query',
      scope: 'openid profile email',
      state: state.state,
      nonce: state.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      'client-request-id': randomUUID(),
    };
    if (options.loginHint) params.login_hint = options.loginHint.slice(0, 254);
    if (state.mode === 'reauth') {
      params.prompt = 'login';
      params.max_age = '0';
    } else if (state.mode === 'link') {
      params.prompt = 'select_account';
    }
    return {
      redirectUrl: oidc.buildAuthorizationUrl(config, params).toString(),
      stateCookie: sealState(state),
    };
  },

  async handleCallback(params, stateCookie, meta) {
    const verified = await verifyCallback(params, stateCookie);
    if ('status' in verified) return verified;
    switch (verified.state.mode) {
      case 'reauth':
        return handleReauth(verified);
      case 'link':
        return handleLink(verified, meta);
      case 'login':
        return handleLogin(verified, meta);
    }
  },

  async unlinkIdentity(actor, provider) {
    if (actor.authMethod === 'api_token' || actor.authMethod === 'system') {
      throw new ForbiddenError();
    }
    requireRecentAuth(actor, REAUTH_MINUTES);
    const user = await findAuthUserById(readDb(), actor.userId);
    if (!user || user.deleted) throw new NotFoundError('user');
    // Ohne lokales Passwort wäre das Konto danach nicht mehr erreichbar.
    if (!user.hasPassword) {
      throw new ConflictError('conflict', { detail: 'no_local_password' });
    }
    await withTx(async (tx) => {
      const removed = await deleteIdentities(tx, actor.userId, provider);
      if (removed === 0) throw new NotFoundError('identity');
      // Entra-Rollen werden ohne Identität nicht mehr synchronisiert – sofort entfernen.
      await replaceEntraRoles(tx, actor.userId, []);
      await audit.record(tx, actor, {
        action: 'auth.identity.unlinked',
        entityType: 'user',
        entityId: actor.userId,
        entityLabel: user.email,
        customerId: user.customerId,
        diff: { provider },
      });
    });
    const session = await currentSession();
    await sessionService.revokeAllForUser(actor.userId, {
      exceptSessionId: session?.sessionId ?? undefined,
    });
  },
};
