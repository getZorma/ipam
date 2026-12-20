/**
 * Lokaler Login (Plan B §1.3, §1.7, §1.8) – Besitzer AP-B1.
 *
 * - Lokale Konten sind immer verfügbar; Entra ist optional (`loginOptions()`).
 * - Nach außen gibt es bei jedem Fehlschlag dieselbe Antwort („Anmeldung fehlgeschlagen“):
 *   unbekanntes Konto, falsches Passwort, deaktiviertes Konto und gesperrter Kunde sind nicht
 *   unterscheidbar – auch nicht über die Antwortzeit (Dummy-Verify).
 * - Brute-Force-Schutz über `RATE_LIMITS` (atomar in `rate_limit_buckets`), nie dauerhaft.
 * - 2FA nur, wenn eingerichtet (bzw. erzwungen ⇒ Einrichtung); `mfa_pending`-Sessions gelten
 *   nicht als angemeldet, 5 Fehlversuche verwerfen den Login-Vorgang.
 * - Session-Fixation: Jede Anmeldung erzeugt ein neues Token, nach dem zweiten Faktor wird
 *   erneut rotiert.
 *
 * Die Methoden lesen und schreiben das Session-Cookie über `next/headers` und sind deshalb nur
 * in Server Actions und Route Handlers aufrufbar.
 */
import 'server-only';
import { cookies } from 'next/headers';
import { LOCALE_COOKIE } from '@/i18n/config';
import { audit } from '../audit';
import type { Actor } from '../authz/types';
import { getEnv } from '../config/env';
import type { AuditActorRef } from '../contracts/audit';
import {
  type LoginResult,
  type LoginService,
  RATE_LIMITS,
  type RequestMeta,
} from '../contracts/auth';
import type { SessionAuthMethod } from '../contracts/enums';
import { withTx } from '../db/tx';
import { NotImplementedError, RateLimitedError, UnauthenticatedError } from '../errors';
import { logger } from '../log';
import { mailer } from '../mail/mailer';
import {
  type LoginAccount,
  findLoginAccountByEmail,
  findLoginAccountById,
  replacePasswordHash,
  touchLastLogin,
} from '../repo/auth/credential-repo';
import { getAuthContext } from './context';
import { safeReturnTo } from './csrf';
import { DEV_ACTOR_COOKIE, isDevAuthEnabled } from './dev-auth';
import { entraService } from './entra-service';
import { passwordService } from './password-service';
import { rateLimiter } from './rate-limiter';
import {
  type SessionUser,
  clearSessionCookie,
  createSession,
  dropCurrentSession,
  isAccountUsable,
  readSessionToken,
  rotateSessionCookie,
  sessionService,
} from './session-service';
import { totpService } from './totp-service';

type FailureReason =
  | 'unknown_account'
  | 'bad_password'
  | 'no_password'
  | 'inactive'
  | 'locked'
  | 'bad_second_factor'
  | 'second_factor_discarded'
  | 'reauth_failed';

/** Startseite je Zielgruppe (Rücksprungziel, wenn keines angegeben ist). */
export const homePathFor = (userType: 'staff' | 'customer'): string =>
  userType === 'staff' ? '/' : '/portal';

/** Wohin nach einem Login, der noch einen Schritt verlangt (Seiten von AP-B3). */
export const ACCOUNT_SECURITY_PATH = '/account/security';

/**
 * Progressive Verzögerung nach Fehlversuchen desselben Kontos von derselben Adresse
 * (B §1.7): 0,25 s · 0,5 s · 1 s · 2 s, höchstens 3 s.
 */
export function failureDelayMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(250 * 2 ** (failures - 1), 3_000);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function delayAfterFailure(failures: number): Promise<void> {
  // In Tests ohne Wartezeit; die Staffelung selbst ist in `failureDelayMs` geprüft.
  if (getEnv().NODE_ENV === 'test') return;
  await sleep(failureDelayMs(failures));
}

/** Akteur für Audit-Einträge eines (noch) nicht geladenen Benutzers. */
function auditActor(user: SessionUser, method: SessionAuthMethod, meta: RequestMeta): Actor {
  const base = {
    userId: user.id,
    displayName: user.displayName,
    grants: [],
    authMethod: method,
    mfa: false,
    reauthAt: null,
    tokenScopes: null,
    readOnlyToken: false,
    requestId: meta.requestId,
    ip: meta.ip,
  } as const;
  return user.type === 'customer' && user.customerId !== null
    ? { ...base, type: 'customer', customerId: user.customerId }
    : { ...base, type: 'staff', customerId: null };
}

const anonymous = (label: string, meta: RequestMeta): AuditActorRef => ({
  kind: 'anonymous',
  label: label.slice(0, 255),
  ip: meta.ip,
  requestId: meta.requestId,
});

async function auditFailure(
  email: string,
  account: LoginAccount | null,
  reason: FailureReason,
  meta: RequestMeta,
): Promise<void> {
  try {
    await withTx((tx) =>
      audit.record(tx, anonymous(email, meta), {
        action: 'auth.login.failure',
        entityType: 'user',
        entityId: account?.user.id ?? null,
        entityLabel: email,
        customerId: account?.user.customerId ?? null,
        diff: { reason },
      }),
    );
  } catch (error) {
    // Ein nicht schreibbares Audit-Log darf die (ohnehin ablehnende) Antwort nicht verändern.
    logger.error({ err: error }, 'Audit-Eintrag auth.login.failure fehlgeschlagen');
  }
}

async function auditSuccess(
  user: SessionUser,
  method: SessionAuthMethod,
  meta: RequestMeta,
  mfa: boolean,
): Promise<void> {
  await withTx(async (tx) => {
    await touchLastLogin(user.id, new Date(), tx);
    await audit.record(tx, auditActor(user, method, meta), {
      action: 'auth.login.success',
      entityType: 'user',
      entityId: user.id,
      entityLabel: user.email,
      customerId: user.customerId,
      diff: { method, mfa },
    });
  });
}

/** Konto wurde durch diesen Fehlversuch gesperrt: Audit-Eintrag und Hinweis an den Inhaber. */
async function accountLocked(
  email: string,
  account: LoginAccount | null,
  retryAfterSeconds: number,
  meta: RequestMeta,
): Promise<void> {
  try {
    await withTx((tx) =>
      audit.record(tx, anonymous(email, meta), {
        action: 'auth.account.locked',
        entityType: 'user',
        entityId: account?.user.id ?? null,
        entityLabel: email,
        customerId: account?.user.customerId ?? null,
        diff: { lockedForSeconds: retryAfterSeconds },
      }),
    );
  } catch (error) {
    logger.error({ err: error }, 'Audit-Eintrag auth.account.locked fehlgeschlagen');
  }
  if (!account || !isAccountUsable(account)) return;
  // Mail an den Inhaber (B §1.7) – der Versand darf den Login-Pfad weder bremsen noch brechen.
  void (async () => {
    try {
      if (!mailer.isConfigured()) return;
      await mailer.send({
        to: account.user.email,
        template: 'account_locked',
        locale: account.user.locale === 'en' ? 'en' : 'de',
        data: {
          displayName: account.user.displayName,
          minutes: String(Math.ceil(retryAfterSeconds / 60)),
        },
      });
    } catch (error) {
      if (!(error instanceof NotImplementedError)) {
        logger.warn({ err: error }, 'Hinweis-Mail zur Kontosperre nicht versendet');
      }
    }
  })();
}

/** 2FA-Zustand eines Kontos. Solange AP-B3 nicht gemergt ist, gibt es keinen zweiten Faktor. */
async function secondFactorState(
  user: SessionUser,
): Promise<{ enabled: boolean; required: boolean }> {
  try {
    const [status, required] = await Promise.all([
      totpService.status(user.id),
      totpService.isRequiredFor({ type: user.type, customerId: user.customerId }),
    ]);
    return { enabled: status.enabled, required: required || status.required };
  } catch (error) {
    if (error instanceof NotImplementedError) return { enabled: false, required: false };
    // Im Zweifel nicht ohne zweiten Faktor anmelden.
    throw error;
  }
}

/** Sprache des Kontos als Cookie, sofern der Benutzer nicht schon selbst gewählt hat. */
async function rememberLocale(user: SessionUser): Promise<void> {
  const store = await cookies();
  if (store.get(LOCALE_COOKIE)) return;
  store.set(LOCALE_COOKIE, user.locale, {
    path: '/',
    sameSite: 'lax',
    maxAge: 365 * 24 * 3600,
  });
}

/**
 * Läuft für diesen Request ein Login-Vorgang, der auf den zweiten Faktor wartet?
 * (Seite `/login/2fa`: ohne laufenden Vorgang zurück zum Login.)
 */
export async function hasPendingSecondFactor(): Promise<boolean> {
  const token = await readSessionToken();
  if (!token) return false;
  const validated = await sessionService.validateWithUser(token);
  return validated?.session.stage === 'mfa_pending';
}

function toSessionUser(account: LoginAccount): SessionUser {
  const { user } = account;
  return {
    id: user.id,
    type: user.type,
    customerId: user.customerId,
    email: user.email,
    displayName: user.displayName,
    locale: user.locale === 'en' ? 'en' : 'de',
    mustChangePassword: user.mustChangePassword,
  };
}

function afterLogin(user: SessionUser, required: boolean, returnTo?: string): LoginResult {
  if (required) return { status: 'mfa_setup_required' };
  if (user.mustChangePassword) return { status: 'password_change_required' };
  return { status: 'ok', redirectTo: safeReturnTo(returnTo, homePathFor(user.type)) };
}

export const loginService: LoginService = {
  async loginWithPassword(input, meta) {
    const email = input.email.trim().toLowerCase();
    // Ohne bekannte Client-IP (kein vertrauenswürdiger Proxy) lässt sich nicht je Adresse zählen.
    const ipKey = meta.ip;
    const accountKey = email;
    const accountIpKey = `${email}|${ipKey ?? '-'}`;

    // Jeder Versuch wird gezählt, BEVOR das Passwort geprüft wird (atomar in der Datenbank):
    // Auch parallele Requests können so nie mehr Passwörter probieren, als das Limit erlaubt.
    // Ein erfolgreicher Login nimmt seine Zählung wieder zurück – übrig bleiben Fehlversuche.
    if (ipKey) {
      const ipAttempt = await rateLimiter.attempt(RATE_LIMITS.loginIp, ipKey);
      if (!ipAttempt.allowed) throw new RateLimitedError(ipAttempt.retryAfterSeconds);
    }
    // Erst Konto + Adresse, dann das Konto: Versuche, die schon an der eigenen Adresse
    // scheitern, zählen nicht gegen das Konto – eine einzelne Adresse kann es so nicht sperren.
    const accountIpAttempt = await rateLimiter.attempt(RATE_LIMITS.loginAccountIp, accountIpKey);
    const accountAttempt = accountIpAttempt.allowed
      ? await rateLimiter.attempt(RATE_LIMITS.loginAccount, accountKey)
      : null;

    if (!accountIpAttempt.allowed || !accountAttempt?.allowed) {
      // Gesperrt: gleiche Rechenzeit wie ein echter Versuch, das Passwort wird nicht geprüft.
      await passwordService.verify(null, input.password);
      await auditFailure(email, null, 'locked', meta);
      if (accountAttempt?.justBlocked) {
        // Dieser Versuch hat die Kontosperre ausgelöst (bei parallelen Versuchen genau einer).
        await accountLocked(
          email,
          await findLoginAccountByEmail(email),
          accountAttempt.retryAfterSeconds,
          meta,
        );
      }
      return {
        status: 'failed',
        retryAfterSeconds: Math.max(
          accountIpAttempt.allowed ? 0 : accountIpAttempt.retryAfterSeconds,
          accountAttempt && !accountAttempt.allowed ? accountAttempt.retryAfterSeconds : 0,
        ),
      };
    }

    const account = await findLoginAccountByEmail(email);
    const hash = account?.user.passwordHash ?? null;
    const passwordOk = await passwordService.verify(hash, input.password);

    if (!account || !hash || !passwordOk || !isAccountUsable(account)) {
      const reason: FailureReason = !account
        ? 'unknown_account'
        : !hash
          ? 'no_password'
          : !passwordOk
            ? 'bad_password'
            : 'inactive';
      await auditFailure(email, account, reason, meta);
      await delayAfterFailure(accountIpAttempt.count);
      // War das der letzte Versuch des Fensters, nennt die Antwort die Wartezeit – für jede
      // E-Mail-Adresse gleich, ob es das Konto gibt oder nicht.
      const exhausted = [
        [RATE_LIMITS.loginAccountIp, accountIpAttempt],
        [RATE_LIMITS.loginAccount, accountAttempt],
      ] as const;
      const retryAfterSeconds = Math.max(
        0,
        ...exhausted
          .filter(([, attempt]) => attempt.remaining === 0)
          .map(([rule]) => ('blockSeconds' in rule ? rule.blockSeconds : rule.windowSeconds)),
      );
      return retryAfterSeconds > 0 ? { status: 'failed', retryAfterSeconds } : { status: 'failed' };
    }

    // --- Passwort stimmt, Konto ist nutzbar ---------------------------------------------
    await Promise.all([
      rateLimiter.reset(RATE_LIMITS.loginAccountIp, accountIpKey),
      rateLimiter.forgive(RATE_LIMITS.loginAccount, accountKey),
      ipKey ? rateLimiter.forgive(RATE_LIMITS.loginIp, ipKey) : null,
    ]);

    if (passwordService.needsRehash(hash)) {
      try {
        await replacePasswordHash(
          account.user.id,
          hash,
          await passwordService.hash(input.password),
        );
      } catch (error) {
        logger.warn({ err: error, userId: account.user.id }, 'Rehash fehlgeschlagen');
      }
    }

    const user = toSessionUser(account);
    const secondFactor = await secondFactorState(user);

    if (secondFactor.enabled) {
      await createSession({
        userId: user.id,
        authMethod: 'password',
        stage: 'mfa_pending',
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return { status: 'mfa_required' };
    }

    await createSession({
      userId: user.id,
      authMethod: 'password',
      stage: 'active',
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    await auditSuccess(user, 'password', meta, false);
    await rememberLocale(user);
    return afterLogin(user, secondFactor.required, input.returnTo);
  },

  async verifySecondFactor(input, meta) {
    const token = await readSessionToken();
    const validated = token ? await sessionService.validateWithUser(token) : null;
    if (!validated || validated.session.stage !== 'mfa_pending') {
      // Kein laufender Login-Vorgang (abgelaufen, verworfen oder bereits abgeschlossen).
      if (token && !validated) await clearSessionCookie();
      return { status: 'failed' };
    }
    const { session, user } = validated;
    const account: LoginAccount | null = await findLoginAccountById(user.id);

    // Auch hier zuerst zählen, dann prüfen: höchstens fünf Codes je Login-Vorgang, auch parallel.
    const attempt = await sessionService.beginMfaAttempt(session.id);
    if (!attempt.allowed) {
      await clearSessionCookie();
      await auditFailure(user.email, account, 'second_factor_discarded', meta);
      return { status: 'failed' };
    }

    let verified = false;
    try {
      verified = (await totpService.verify(user.id, input.code)).ok;
    } catch (error) {
      if (!(error instanceof NotImplementedError)) throw error;
    }

    if (!verified) {
      if (attempt.last) {
        // Fünfter Fehlversuch: der Login-Vorgang ist verworfen.
        await sessionService.discardPending(session.id);
        await clearSessionCookie();
      }
      await auditFailure(
        user.email,
        account,
        attempt.last ? 'second_factor_discarded' : 'bad_second_factor',
        meta,
      );
      return { status: 'failed' };
    }

    await sessionService.completeMfa(session.id);
    // Neues Token nach dem zweiten Faktor: das Token des halbfertigen Logins wird wertlos.
    await rotateSessionCookie(session.id);
    await auditSuccess(user, session.authMethod, meta, true);
    await rememberLocale(user);
    return afterLogin(user, false, input.returnTo);
  },

  async reauthenticate(actor, input, meta) {
    const context = await getAuthContext();
    if (!context || context.userId !== actor.userId) throw new UnauthenticatedError();
    if (context.authMethod === 'api_token') return { ok: false };
    // Dev-Attrappe: keine Session, `reauthAt` ist dort immer „jetzt“.
    if (context.devGrants && isDevAuthEnabled()) return { ok: true };
    if (context.sessionId === null) return { ok: false };

    const key = `reauth:${actor.userId}|${meta.ip ?? '-'}`;
    // Zählen vor dem Prüfen (siehe loginWithPassword).
    const attempt = await rateLimiter.attempt(RATE_LIMITS.loginAccountIp, key);
    if (!attempt.allowed) throw new RateLimitedError(attempt.retryAfterSeconds);

    const account = await findLoginAccountById(actor.userId);
    const hash = account?.user.passwordHash ?? null;
    let ok = (await passwordService.verify(hash, input.password)) && account !== null;
    if (ok && account && !isAccountUsable(account)) ok = false;

    if (ok && account) {
      const secondFactor = await secondFactorState(toSessionUser(account));
      if (secondFactor.enabled) {
        ok = input.code ? (await totpService.verify(actor.userId, input.code)).ok : false;
      }
    }

    if (!ok) {
      await auditFailure(account?.user.email ?? actor.displayName, account, 'reauth_failed', meta);
      return { ok: false };
    }
    await rateLimiter.reset(RATE_LIMITS.loginAccountIp, key);
    await sessionService.markReauthenticated(context.sessionId);
    return { ok: true };
  },

  async logout(meta) {
    const dropped = await dropCurrentSession();
    await clearSessionCookie();
    if (isDevAuthEnabled()) (await cookies()).delete(DEV_ACTOR_COOKIE);
    if (!dropped || dropped.session.stage !== 'active') return;
    try {
      await withTx((tx) =>
        audit.record(tx, auditActor(dropped.user, dropped.session.authMethod, meta), {
          action: 'auth.logout',
          entityType: 'session',
          entityId: dropped.session.id,
          entityLabel: dropped.user.email,
          customerId: dropped.user.customerId,
        }),
      );
    } catch (error) {
      logger.error({ err: error }, 'Audit-Eintrag auth.logout fehlgeschlagen');
    }
  },

  async loginOptions() {
    try {
      return { local: true, entra: (await entraService.isEnabled()) === true };
    } catch (error) {
      // Entra ist optional: nicht konfiguriert, noch nicht gemergt oder gerade nicht lesbar –
      // der lokale Login steht immer zur Verfügung.
      if (!(error instanceof NotImplementedError)) {
        logger.warn({ err: error }, 'Entra-Status nicht lesbar – nur lokaler Login');
      }
      return { local: true, entra: false };
    }
  },
};
