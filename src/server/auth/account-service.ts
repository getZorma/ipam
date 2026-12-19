/**
 * Konto-Lifecycle (Plan B §1.3, §1.4) – Besitzer AP-B3.
 *
 * - Einladung: 7 Tage, einmalig, nur Hash gespeichert. Ohne SMTP (oder bei Versandfehler) wird
 *   der Link dem Einladenden einmalig zurückgegeben.
 * - Passwort-Reset: antwortet immer gleich (keine Enumeration, Versand im Hintergrund), Token
 *   30 min, einmalig; danach sind alle Sessions und offenen Tokens ungültig, Benachrichtigung
 *   per Mail. Der Reset ersetzt die 2FA nicht.
 * - Passwortwechsel: aktuelles Passwort nötig, andere Sessions enden, Session-Token rotiert.
 * - E-Mail-Änderung nur mit Bestätigungslink an die neue Adresse (Re-Auth ≤ 5 min).
 */
import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { audit } from '../audit';
import { systemActor } from '../authz/actor';
import type { Actor } from '../authz/types';
import { visibilityFor } from '../authz/visibility';
import { getEnv } from '../config/env';
import {
  type AccountSecurityDto,
  type AccountService,
  type InviteResult,
  type LoginResult,
  type MailMessage,
  type PasswordPolicyIssue,
  RATE_LIMITS,
  type RequestMeta,
  type SessionDto,
} from '../contracts/auth';
import type { UserTokenType } from '../contracts/enums';
import { LOCALES, type Locale } from '../contracts/users';
import { withTx } from '../db/tx';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  NotImplementedError,
  RateLimitedError,
  UpstreamUnavailableError,
  ValidationError,
} from '../errors';
import { enforceRateLimit } from '../http/guards';
import { logger } from '../log';
import { mailer, sendInBackground } from '../mail/mailer';
import {
  type AuthUserRow,
  findAuthUserById,
  findLiveUserByEmail,
  isEmailTaken,
  isLoginAllowed,
  listIdentitiesForUser,
} from '../repo/auth/identity-repo';
import {
  type UserTokenRow,
  findCredentials,
  findUserTokenByHash,
  insertUserToken,
  invalidateOpenUserTokens,
  lockUser,
  lockUserTokenByHash,
  markUserTokenUsed,
  setEmail,
  setPassword,
} from '../repo/auth/user-token-repo';
import { findCustomer, readDb } from '../repo/base';
import { apiTokenService } from './api-token-service';
import { requireRecentAuth } from './context';
import { userAuditActor } from './entra/audit-actor';
import { setSessionCookie } from './entra/cookies';
import { currentSession } from './entra/current-session';
import { entraService } from './entra-service';
import { passwordService } from './password-service';
import { sessionService } from './session-service';
import { totpService } from './totp-service';

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const RESET_TTL_MS = 30 * 60 * 1000;
export const EMAIL_CHANGE_TTL_MS = 24 * 60 * 60 * 1000;
const REAUTH_MINUTES = 5;

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();
const newToken = () => randomBytes(32).toString('base64url');

const localeOf = (user: { locale: string }): Locale =>
  (LOCALES as readonly string[]).includes(user.locale) ? (user.locale as Locale) : 'de';

function link(path: string): string {
  return new URL(path, getEnv().BASE_URL).toString();
}

function formatExpiry(date: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'de-DE', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Europe/Berlin',
  }).format(date);
}

function assertInteractive(actor: Actor): void {
  if (actor.authMethod === 'api_token' || actor.authMethod === 'system') throw new ForbiddenError();
}

const invalidToken = () => new NotFoundError('token');

function isUsable(
  row: UserTokenRow | null,
  type: UserTokenType,
  now = new Date(),
): row is UserTokenRow {
  return (
    !!row && row.type === type && row.usedAt === null && row.expiresAt.getTime() > now.getTime()
  );
}

/** Token prüfen (ohne Sperre) und den zugehörigen, noch nutzbaren Benutzer liefern. */
async function peek(
  token: string,
  type: UserTokenType,
): Promise<{ row: UserTokenRow; user: AuthUserRow } | null> {
  if (token.length < 20 || token.length > 256) return null;
  const row = await findUserTokenByHash(readDb(), sha256(token));
  if (!isUsable(row, type)) return null;
  const user = await findAuthUserById(readDb(), row.userId);
  if (!user || user.deleted || user.status === 'disabled') return null;
  if (user.type === 'customer' && (user.customerStatus !== 'active' || user.customerDeleted)) {
    return null;
  }
  return { row, user };
}

async function checkPassword(password: string, user: AuthUserRow): Promise<void> {
  const issues: PasswordPolicyIssue[] = await passwordService.checkPolicy(password, {
    email: user.email,
    displayName: user.displayName,
  });
  if (issues.length > 0) {
    throw new ValidationError(issues.map((code) => ({ path: 'password', code, message: code })));
  }
}

/**
 * Löst ein Einmal-Token in einer Transaktion ein (Sperre + bedingtes UPDATE): Doppelte oder
 * parallele Verwendung scheitert mit 404.
 */
async function consume<T>(
  token: string,
  type: UserTokenType,
  apply: (
    tx: Parameters<Parameters<typeof withTx>[0]>[0],
    row: UserTokenRow,
    now: Date,
  ) => Promise<T>,
): Promise<T> {
  return withTx(async (tx) => {
    const now = new Date();
    const row = await lockUserTokenByHash(tx, sha256(token));
    if (!isUsable(row, type, now)) throw invalidToken();
    if (!(await markUserTokenUsed(tx, row.id, now))) throw invalidToken();
    return apply(tx, row, now);
  });
}

async function startSession(user: AuthUserRow, meta: RequestMeta): Promise<LoginResult> {
  const { token, session } = await sessionService.create({
    userId: user.id,
    authMethod: 'password',
    stage: 'active',
    mfa: false,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  await setSessionCookie(token, session.absoluteExpiresAt);
  if (await totpService.isRequiredFor(user)) {
    const status = await totpService.status(user.id);
    if (!status.enabled) return { status: 'mfa_setup_required' };
  }
  return { status: 'ok', redirectTo: user.type === 'customer' ? '/portal' : '/' };
}

async function sendOrThrow(message: MailMessage): Promise<void> {
  try {
    await mailer.send(message);
  } catch (error) {
    logger.error({ template: message.template, err: error }, 'Mailversand fehlgeschlagen');
    throw new UpstreamUnavailableError({ detail: 'mail_failed', cause: error });
  }
}

export const accountService: AccountService = {
  async createInvite(userId, createdBy) {
    const user = await findAuthUserById(readDb(), userId);
    if (!user || user.deleted) throw new NotFoundError('user');
    if (user.status === 'disabled')
      throw new ConflictError('conflict', { detail: 'user_disabled' });

    const creator = createdBy ? await findAuthUserById(readDb(), createdBy) : null;
    const actor = creator
      ? userAuditActor(creator, { ip: null, requestId: 'invite' })
      : systemActor('Einladung (Einrichtung)');
    const token = newToken();
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

    await withTx(async (tx) => {
      const now = new Date();
      await invalidateOpenUserTokens(tx, userId, now, ['invite']);
      await insertUserToken(tx, {
        userId,
        type: 'invite',
        tokenHash: sha256(token),
        payload: null,
        expiresAt,
        createdBy,
      });
      await audit.record(tx, actor, {
        action: 'user.invited',
        entityType: 'user',
        entityId: userId,
        entityLabel: user.email,
        customerId: user.customerId,
        diff: { expiresAt: expiresAt.toISOString(), createdBy },
      });
    });

    const inviteLink = link(`/invite/${token}`);
    if (mailer.isConfigured()) {
      try {
        await mailer.send({
          to: user.email,
          template: 'invite',
          locale: localeOf(user),
          data: {
            name: user.displayName,
            link: inviteLink,
            expires: formatExpiry(expiresAt, localeOf(user)),
          },
        });
        return { mailed: true, inviteLink: null, expiresAt } satisfies InviteResult;
      } catch (error) {
        // Fallback: Link dem Einladenden anzeigen, statt die Einladung scheitern zu lassen.
        logger.error({ err: error, userId }, 'Einladungsmail fehlgeschlagen – Link wird angezeigt');
      }
    }
    return { mailed: false, inviteLink, expiresAt } satisfies InviteResult;
  },

  async peekToken(token, type) {
    const found = await peek(token, type);
    return found ? { email: found.user.email, displayName: found.user.displayName } : null;
  },

  async acceptInvite(input, meta) {
    const found = await peek(input.token, 'invite');
    if (!found) throw invalidToken();
    await checkPassword(input.password, found.user);
    const passwordHash = await passwordService.hash(input.password);

    await consume(input.token, 'invite', async (tx, row, now) => {
      await lockUser(tx, row.userId);
      await setPassword(tx, row.userId, { passwordHash, now, activate: true });
      await invalidateOpenUserTokens(tx, row.userId, now, ['invite', 'password_reset']);
      await audit.record(tx, userAuditActor(found.user, meta), {
        action: 'auth.password.changed',
        entityType: 'user',
        entityId: row.userId,
        entityLabel: found.user.email,
        customerId: found.user.customerId,
        diff: { via: 'invite', status: [found.user.status, 'active'] },
      });
    });

    const user = await findAuthUserById(readDb(), found.user.id);
    if (!user || !isLoginAllowed(user)) return { status: 'failed' };
    return startSession(user, meta);
  },

  async requestPasswordReset(email, meta) {
    const normalized = email.trim().toLowerCase();
    try {
      await enforceRateLimit(RATE_LIMITS.resetIp, meta.ip ?? 'unknown');
      await enforceRateLimit(RATE_LIMITS.resetAccount, normalized);
    } catch (error) {
      // Still verwerfen (B §1.7) – die Antwort bleibt dieselbe.
      if (error instanceof RateLimitedError) return;
      throw error;
    }
    if (!mailer.isConfigured()) {
      logger.warn('Passwort-Reset angefordert, aber SMTP ist nicht konfiguriert');
      return;
    }
    const user = await findLiveUserByEmail(readDb(), normalized);
    // Nur aktive Konten mit lokalem Passwort; Entra-only-Konten bekommen so kein Passwort.
    if (!user || !isLoginAllowed(user) || !user.hasPassword) return;

    const token = newToken();
    const expiresAt = new Date(Date.now() + RESET_TTL_MS);
    await withTx(async (tx) => {
      const now = new Date();
      await invalidateOpenUserTokens(tx, user.id, now, ['password_reset']);
      await insertUserToken(tx, {
        userId: user.id,
        type: 'password_reset',
        tokenHash: sha256(token),
        payload: null,
        expiresAt,
        createdBy: null,
      });
      await audit.record(
        tx,
        { kind: 'anonymous', label: normalized, ip: meta.ip, requestId: meta.requestId },
        {
          action: 'auth.password.reset_requested',
          entityType: 'user',
          entityId: user.id,
          entityLabel: user.email,
          customerId: user.customerId,
        },
      );
    });
    sendInBackground({
      to: user.email,
      template: 'password_reset',
      locale: localeOf(user),
      data: {
        name: user.displayName,
        link: link(`/reset-password/${token}`),
        expires: formatExpiry(expiresAt, localeOf(user)),
      },
    });
  },

  async resetPassword(input, meta) {
    const found = await peek(input.token, 'password_reset');
    if (!found || !found.user.hasPassword) throw invalidToken();
    await checkPassword(input.password, found.user);
    const passwordHash = await passwordService.hash(input.password);

    await consume(input.token, 'password_reset', async (tx, row, now) => {
      await lockUser(tx, row.userId);
      await setPassword(tx, row.userId, { passwordHash, now });
      // Alle offenen Einmal-Tokens (Reset, Einladung, E-Mail-Änderung) verfallen.
      await invalidateOpenUserTokens(tx, row.userId, now);
      await audit.record(tx, userAuditActor(found.user, meta), {
        action: 'auth.password.reset',
        entityType: 'user',
        entityId: row.userId,
        entityLabel: found.user.email,
        customerId: found.user.customerId,
      });
    });
    await sessionService.revokeAllForUser(found.user.id);
    sendInBackground({
      to: found.user.email,
      template: 'password_changed',
      locale: localeOf(found.user),
      data: { name: found.user.displayName },
    });
  },

  async changePassword(actor, input) {
    assertInteractive(actor);
    const user = await findAuthUserById(readDb(), actor.userId);
    const credentials = await findCredentials(readDb(), actor.userId);
    if (!user || user.deleted) throw new NotFoundError('user');
    if (!credentials?.passwordHash) {
      throw new ConflictError('conflict', { detail: 'no_local_password' });
    }
    // Schutz gegen Raten mit gestohlener Session.
    await enforceRateLimit(RATE_LIMITS.loginAccount, `password-change:${actor.userId}`);
    if (!(await passwordService.verify(credentials.passwordHash, input.currentPassword))) {
      throw new ValidationError([
        {
          path: 'currentPassword',
          code: 'invalid_current_password',
          message: 'invalid_current_password',
        },
      ]);
    }
    await checkPassword(input.newPassword, user);
    const passwordHash = await passwordService.hash(input.newPassword);

    await withTx(async (tx) => {
      const now = new Date();
      await lockUser(tx, actor.userId);
      await setPassword(tx, actor.userId, { passwordHash, now });
      await invalidateOpenUserTokens(tx, actor.userId, now, ['password_reset']);
      await audit.record(tx, actor, {
        action: 'auth.password.changed',
        entityType: 'user',
        entityId: actor.userId,
        entityLabel: user.email,
        customerId: user.customerId,
        diff: { via: 'self' },
      });
    });

    const session = await currentSession();
    await sessionService.revokeAllForUser(actor.userId, {
      exceptSessionId: session?.sessionId ?? undefined,
    });
    if (session?.sessionId) {
      const rotated = await sessionService.rotate(session.sessionId);
      await setSessionCookie(rotated.token, rotated.session.absoluteExpiresAt);
    }
    sendInBackground({
      to: user.email,
      template: 'password_changed',
      locale: localeOf(user),
      data: { name: user.displayName },
    });
  },

  async requestEmailChange(actor, newEmail) {
    assertInteractive(actor);
    requireRecentAuth(actor, REAUTH_MINUTES);
    if (!mailer.isConfigured()) {
      throw new UpstreamUnavailableError({ detail: 'smtp_not_configured' });
    }
    const user = await findAuthUserById(readDb(), actor.userId);
    if (!user || user.deleted) throw new NotFoundError('user');
    const email = newEmail.trim().toLowerCase();
    if (email === user.email) {
      throw new ValidationError([{ path: 'email', code: 'unchanged', message: 'unchanged' }]);
    }
    if (await isEmailTaken(readDb(), email, user.id)) throw new ConflictError('duplicate');

    const token = newToken();
    const expiresAt = new Date(Date.now() + EMAIL_CHANGE_TTL_MS);
    await withTx(async (tx) => {
      await invalidateOpenUserTokens(tx, user.id, new Date(), ['email_change']);
      await insertUserToken(tx, {
        userId: user.id,
        type: 'email_change',
        tokenHash: sha256(token),
        payload: { newEmail: email },
        expiresAt,
        createdBy: actor.userId,
      });
    });
    await sendOrThrow({
      to: email,
      template: 'email_change',
      locale: localeOf(user),
      data: {
        name: user.displayName,
        email,
        link: link(`/account/security/email/${token}`),
        expires: formatExpiry(expiresAt, localeOf(user)),
      },
    });
  },

  async confirmEmailChange(token) {
    const found = await peek(token, 'email_change');
    if (!found) throw invalidToken();
    const newEmail =
      typeof found.row.payload?.newEmail === 'string' ? found.row.payload.newEmail : null;
    if (!newEmail) throw invalidToken();
    const oldEmail = found.user.email;

    await consume(token, 'email_change', async (tx, row) => {
      await lockUser(tx, row.userId);
      if (await isEmailTaken(tx, newEmail, row.userId)) throw new ConflictError('duplicate');
      await setEmail(tx, row.userId, newEmail);
      await audit.record(tx, userAuditActor(found.user, { ip: null, requestId: 'email-change' }), {
        action: 'auth.email.changed',
        entityType: 'user',
        entityId: row.userId,
        entityLabel: newEmail,
        customerId: found.user.customerId,
        diff: { email: [oldEmail, newEmail] },
      });
    });
    sendInBackground({
      to: oldEmail,
      template: 'email_changed_notice',
      locale: localeOf(found.user),
      data: { name: found.user.displayName, email: newEmail },
    });
  },
};

// --- Konto-Seite ------------------------------------------------------------------------

async function ownSessions(userId: number, currentId: number | null): Promise<SessionDto[]> {
  try {
    return await sessionService.listForUser(userId, currentId);
  } catch (error) {
    // Bis AP-B1 gemergt ist, gibt es keine Session-Liste.
    if (error instanceof NotImplementedError) return [];
    throw error;
  }
}

/** Daten für `/account/security` (nur das eigene Konto). */
export async function getAccountSecurity(actor: Actor): Promise<AccountSecurityDto> {
  assertInteractive(actor);
  const user = await findAuthUserById(readDb(), actor.userId);
  if (!user || user.deleted) throw new NotFoundError('user');
  const [credentials, totp, identities, apiTokens, entraAvailable, session] = await Promise.all([
    findCredentials(readDb(), actor.userId),
    totpService.status(actor.userId),
    listIdentitiesForUser(readDb(), actor.userId),
    apiTokenService.list(actor),
    entraService.isEnabled(),
    currentSession(),
  ]);
  const customer =
    user.customerId !== null
      ? await findCustomer(readDb(), visibilityFor(actor), user.customerId)
      : null;
  return {
    email: user.email,
    hasPassword: !!credentials?.passwordHash,
    passwordChangedAt: credentials?.passwordChangedAt?.toISOString() ?? null,
    totp,
    sessions: await ownSessions(actor.userId, session?.sessionId ?? null),
    identities: identities.map((identity) => ({
      provider: identity.provider,
      emailAtLink: identity.emailAtLink,
      linkedAt: identity.linkedAt.toISOString(),
    })),
    apiTokens,
    entraAvailable,
    customer: customer ? { id: customer.id, label: customer.name } : null,
  };
}

/** Eigene Session beenden (nur Sessions des angemeldeten Benutzers). */
export async function revokeOwnSession(actor: Actor, sessionId: number): Promise<void> {
  assertInteractive(actor);
  const sessions = await ownSessions(actor.userId, null);
  if (!sessions.some((s) => s.id === sessionId)) throw new NotFoundError('session');
  await sessionService.revoke(sessionId);
}

/** Ist SMTP eingerichtet? (Oberfläche: E-Mail-Änderung und „Passwort vergessen“ anbieten.) */
export function isMailConfigured(): boolean {
  return mailer.isConfigured();
}
