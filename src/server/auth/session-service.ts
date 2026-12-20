/**
 * DB-Sessions (Plan B §1.1) – Besitzer AP-B1.
 *
 * - Das Cookie trägt 32 Byte Zufall (base64url); in der Datenbank steht nur SHA-256.
 * - Laufzeiten: idle 8 h, absolut 7 Tage (lokal) bzw. 12 h (Entra) – `SESSION_*_HOURS`.
 * - `mfa_pending`-Sessions (Passwort geprüft, zweiter Faktor steht aus) leben nur wenige
 *   Minuten und gelten nirgends als angemeldet.
 * - Deaktivierter oder gelöschter Benutzer, gesperrter oder gelöschter Kunde ⇒ Session ungültig
 *   (geprüft bei jedem Request, nicht nur beim Login).
 *
 * Schnittstelle für andere Login-Wege (Entra, AP-B2; Einladung, AP-B3): {@link createSession}
 * erzeugt die Session und setzt das Cookie – inklusive Schutz vor Session-Fixation.
 */
import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { audit } from '../audit';
import { getEnv } from '../config/env';
import type { AuditActorRef } from '../contracts/audit';
import {
  type CreateSessionInput,
  SESSION_COOKIE,
  SESSION_COOKIE_DEV,
  type SessionDto,
  type SessionInfo,
  type SessionService,
} from '../contracts/auth';
import type { UserType } from '../contracts/enums';
import { type Locale, LOCALES } from '../contracts/users';
import { withTx } from '../db/tx';
import { logger } from '../log';
import {
  type SessionWithUser,
  activateSession,
  deleteExpiredSessions,
  deleteSession,
  deleteSessionsOfCustomer,
  deleteSessionsOfUser,
  findSessionById,
  findSessionByTokenHash,
  incrementMfaAttempts,
  insertSession,
  listActiveSessionsOfUser,
  replaceSessionToken,
  setSessionReauthAt,
  touchSession,
} from '../repo/auth/session-repo';
import type { SessionRow } from '../repo/rows';

const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Gültigkeit eines Login-Vorgangs zwischen Passwort und zweitem Faktor. */
export const MFA_PENDING_MINUTES = 10;
/** Fehlversuche des zweiten Faktors, nach denen der Login-Vorgang verworfen wird (B §1.7). */
export const MFA_MAX_ATTEMPTS = 5;
/** `last_seen_at`/Idle-Frist höchstens einmal je Minute fortschreiben (kein Schreibzugriff je Request). */
const TOUCH_INTERVAL_MS = 60_000;

const HOUR_MS = 3_600_000;

/** Benutzerdaten, die mit einer gültigen Session geliefert werden (Grundlage des Auth-Kontexts). */
export interface SessionUser {
  id: number;
  type: UserType;
  customerId: number | null;
  email: string;
  displayName: string;
  locale: Locale;
  mustChangePassword: boolean;
}

export interface ValidatedSession {
  session: SessionInfo;
  user: SessionUser;
}

/** Wer beendet die Session(s)? Ohne Angabe erscheint „System“ im Audit-Log. */
export interface RevokeOptions {
  by?: AuditActorRef;
}

/**
 * `SessionService` laut Vertrag, ergänzt um den optionalen Akteur beim Widerruf (für den
 * Audit-Eintrag `auth.session.revoked`) und um {@link SessionServiceImpl.validateWithUser}.
 */
export interface SessionServiceImpl extends SessionService {
  /** Wie `validate()`, liefert zusätzlich den Benutzer. */
  validateWithUser(token: string): Promise<ValidatedSession | null>;
  /**
   * Zählt einen Versuch des zweiten Faktors, BEVOR der Code geprüft wird (atomar – auch
   * parallele Requests prüfen nie mehr als {@link MFA_MAX_ATTEMPTS} Codes je Login-Vorgang).
   * `allowed = false`: das Kontingent ist erschöpft, der Vorgang wurde verworfen.
   * `last`: dies ist der letzte zulässige Versuch.
   */
  beginMfaAttempt(sessionId: number): Promise<{ allowed: boolean; last: boolean }>;
  /** Verwirft einen halbfertigen Login-Vorgang (ohne Audit-Eintrag). */
  discardPending(sessionId: number): Promise<void>;
  revoke(sessionId: number, options?: RevokeOptions): Promise<void>;
  revokeAllForUser(
    userId: number,
    options?: { exceptSessionId?: number } & RevokeOptions,
  ): Promise<number>;
  revokeAllForCustomer(customerId: number, options?: RevokeOptions): Promise<number>;
}

// --- Token ------------------------------------------------------------------------------

export function generateSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

export function hashSessionToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

function toInfo(row: SessionRow): SessionInfo {
  return {
    id: row.id,
    userId: row.userId,
    authMethod: row.authMethod,
    stage: row.stage,
    mfaAt: row.mfaAt,
    reauthAt: row.reauthAt,
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    idleExpiresAt: row.idleExpiresAt,
    absoluteExpiresAt: row.absoluteExpiresAt,
    ip: row.ip,
    userAgent: row.userAgent,
  };
}

function toUser(found: SessionWithUser): SessionUser {
  const { user } = found;
  return {
    id: user.id,
    type: user.type,
    customerId: user.customerId,
    email: user.email,
    displayName: user.displayName,
    locale: (LOCALES as readonly string[]).includes(user.locale) ? (user.locale as Locale) : 'de',
    mustChangePassword: user.mustChangePassword,
  };
}

/** Reguläre Laufzeiten einer vollständig angemeldeten Session ab `now`. */
function activeExpiry(authMethod: SessionRow['authMethod'], now: Date) {
  const env = getEnv();
  const absoluteHours =
    authMethod === 'entra' ? env.SESSION_ENTRA_ABSOLUTE_HOURS : env.SESSION_ABSOLUTE_HOURS;
  const absoluteExpiresAt = new Date(now.getTime() + absoluteHours * HOUR_MS);
  const idle = new Date(now.getTime() + env.SESSION_IDLE_HOURS * HOUR_MS);
  return {
    absoluteExpiresAt,
    idleExpiresAt: idle.getTime() < absoluteExpiresAt.getTime() ? idle : absoluteExpiresAt,
  };
}

/**
 * Darf der Benutzer überhaupt eine Session haben? Deaktiviert/eingeladen/gelöscht ⇒ nein;
 * Kundenkonto ohne aktiven, nicht gelöschten Heimat-Mandanten ⇒ nein.
 */
export function isAccountUsable(found: Pick<SessionWithUser, 'user' | 'customer'>): boolean {
  const { user, customer } = found;
  if (user.deletedAt !== null || user.status !== 'active') return false;
  if (user.type === 'customer') {
    if (user.customerId === null || customer === null) return false;
    if (customer.deletedAt !== null || customer.status !== 'active') return false;
  } else if (user.customerId !== null) {
    return false;
  }
  return true;
}

const SYSTEM_REVOKER: AuditActorRef = { kind: 'system', label: 'Sitzungsverwaltung' };

async function drop(sessionId: number): Promise<void> {
  try {
    await deleteSession(sessionId);
  } catch (error) {
    // Das Verwerfen einer ungültigen Session ist Aufräumen – die Ablehnung gilt auch ohne.
    logger.warn({ err: error, sessionId }, 'Session konnte nicht gelöscht werden');
  }
}

export const sessionService: SessionServiceImpl = {
  async create(input: CreateSessionInput) {
    const now = new Date();
    const token = generateSessionToken();
    const pending = input.stage === 'mfa_pending';
    const pendingUntil = new Date(now.getTime() + MFA_PENDING_MINUTES * 60_000);
    const expiry = pending
      ? { idleExpiresAt: pendingUntil, absoluteExpiresAt: pendingUntil }
      : activeExpiry(input.authMethod, now);

    const id = await insertSession({
      userId: input.userId,
      tokenHash: hashSessionToken(token),
      authMethod: input.authMethod,
      stage: input.stage,
      mfaAt: !pending && input.mfa ? now : null,
      // Der Login selbst ist eine Authentifizierung; bei ausstehendem 2FA erst nach Abschluss.
      reauthAt: pending ? null : now,
      createdAt: now,
      ...expiry,
      ip: input.ip?.slice(0, 45) ?? null,
      userAgent: input.userAgent?.slice(0, 255) ?? null,
    });
    const found = await findSessionById(id);
    if (!found) throw new Error('Session nach dem Anlegen nicht gefunden');
    return { token, session: toInfo(found.session) };
  },

  async validateWithUser(token: string) {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
    const found = await findSessionByTokenHash(hashSessionToken(token));
    if (!found) return null;

    const now = new Date();
    const { session } = found;
    const expired =
      session.absoluteExpiresAt.getTime() <= now.getTime() ||
      session.idleExpiresAt.getTime() <= now.getTime();
    if (expired || !isAccountUsable(found)) {
      await drop(session.id);
      return null;
    }

    let current = session;
    if (
      session.stage === 'active' &&
      now.getTime() - session.lastSeenAt.getTime() >= TOUCH_INTERVAL_MS
    ) {
      const idle = new Date(now.getTime() + getEnv().SESSION_IDLE_HOURS * HOUR_MS);
      const idleExpiresAt =
        idle.getTime() < session.absoluteExpiresAt.getTime() ? idle : session.absoluteExpiresAt;
      try {
        await touchSession(session.id, now, idleExpiresAt);
        current = { ...session, lastSeenAt: now, idleExpiresAt };
      } catch (error) {
        // Lesen bleibt möglich, auch wenn gerade nicht geschrieben werden kann.
        logger.warn({ err: error, sessionId: session.id }, 'Session-Frist nicht verlängert');
      }
    }
    return { session: toInfo(current), user: toUser(found) };
  },

  async validate(token: string) {
    return (await sessionService.validateWithUser(token))?.session ?? null;
  },

  async rotate(sessionId: number) {
    const token = generateSessionToken();
    const replaced = await replaceSessionToken(sessionId, hashSessionToken(token));
    const found = replaced ? await findSessionById(sessionId) : null;
    if (!found) throw new Error('Session existiert nicht mehr');
    return { token, session: toInfo(found.session) };
  },

  async completeMfa(sessionId: number) {
    const found = await findSessionById(sessionId);
    if (!found || found.session.stage !== 'mfa_pending') {
      throw new Error('Session ist nicht im Zustand mfa_pending');
    }
    const now = new Date();
    const activated = await activateSession(
      sessionId,
      now,
      activeExpiry(found.session.authMethod, now),
    );
    if (!activated) throw new Error('Session ist nicht im Zustand mfa_pending');
  },

  async registerMfaFailure(sessionId: number) {
    const attempts = await incrementMfaAttempts(sessionId);
    if (attempts === null) return false;
    if (attempts >= MFA_MAX_ATTEMPTS) {
      await deleteSession(sessionId);
      return false;
    }
    return true;
  },

  async beginMfaAttempt(sessionId: number) {
    const attempts = await incrementMfaAttempts(sessionId);
    if (attempts === null) return { allowed: false, last: false };
    if (attempts > MFA_MAX_ATTEMPTS) {
      await deleteSession(sessionId);
      return { allowed: false, last: false };
    }
    return { allowed: true, last: attempts === MFA_MAX_ATTEMPTS };
  },

  async discardPending(sessionId: number) {
    const found = await findSessionById(sessionId);
    if (found?.session.stage === 'mfa_pending') await deleteSession(sessionId);
  },

  async markReauthenticated(sessionId: number) {
    await setSessionReauthAt(sessionId, new Date());
  },

  async revoke(sessionId: number, options: RevokeOptions = {}) {
    await withTx(async (tx) => {
      const found = await findSessionById(sessionId, tx);
      if (!found) return;
      await deleteSession(sessionId, tx);
      await audit.record(tx, options.by ?? SYSTEM_REVOKER, {
        action: 'auth.session.revoked',
        entityType: 'session',
        entityId: sessionId,
        entityLabel: found.user.email,
        customerId: found.user.customerId,
        diff: { userId: found.user.id, sessions: 1 },
      });
    });
  },

  async revokeAllForUser(
    userId: number,
    options: { exceptSessionId?: number } & RevokeOptions = {},
  ) {
    return withTx(async (tx) => {
      const count = await deleteSessionsOfUser(userId, options.exceptSessionId, tx);
      if (count > 0) {
        await audit.record(tx, options.by ?? SYSTEM_REVOKER, {
          action: 'auth.session.revoked',
          entityType: 'user',
          entityId: userId,
          diff: { userId, sessions: count },
        });
      }
      return count;
    });
  },

  async revokeAllForCustomer(customerId: number, options: RevokeOptions = {}) {
    return withTx(async (tx) => {
      const count = await deleteSessionsOfCustomer(customerId, tx);
      if (count > 0) {
        await audit.record(tx, options.by ?? SYSTEM_REVOKER, {
          action: 'auth.session.revoked',
          entityType: 'customer',
          entityId: customerId,
          customerId,
          diff: { customerId, sessions: count },
        });
      }
      return count;
    });
  },

  async listForUser(userId: number, currentSessionId: number | null): Promise<SessionDto[]> {
    const rows = await listActiveSessionsOfUser(userId, new Date());
    return rows.map((row) => ({
      id: row.id,
      authMethod: row.authMethod,
      createdAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
      ip: row.ip,
      userAgent: row.userAgent,
      current: row.id === currentSessionId,
    }));
  },

  async purgeExpired() {
    return deleteExpiredSessions(new Date());
  },
};

// --- Cookie -----------------------------------------------------------------------------

/** Wird die App über HTTPS ausgeliefert? (maßgeblich ist die öffentliche URL) */
function isSecureOrigin(): boolean {
  return new URL(getEnv().BASE_URL).protocol === 'https:';
}

/**
 * `__Host-ipam_session` (Secure, Path=/, ohne Domain). Nur in der Entwicklung ohne TLS ist das
 * `__Host-`-Präfix nicht nutzbar – dort heißt das Cookie `ipam_session`.
 */
export function sessionCookieName(): string {
  return isSecureOrigin() ? SESSION_COOKIE : SESSION_COOKIE_DEV;
}

export function sessionCookieOptions(expires: Date) {
  return {
    httpOnly: true,
    secure: isSecureOrigin(),
    sameSite: 'lax',
    path: '/',
    expires,
  } as const;
}

/** Token aus dem Session-Cookie des aktuellen Requests (ungeprüft). */
export async function readSessionToken(): Promise<string | null> {
  const value = (await cookies()).get(sessionCookieName())?.value;
  return value && TOKEN_PATTERN.test(value) ? value : null;
}

/**
 * Setzt das Session-Cookie – einzige Stelle für Name und Attribute (HttpOnly, Secure über
 * HTTPS, SameSite=Lax, Path=/, Ablauf = absolute Frist). Nur in Server Actions und Route
 * Handlers aufrufbar (Cookies sind dort schreibbar).
 */
export async function setSessionCookie(token: string, expires: SessionInfo | Date): Promise<void> {
  const expiresAt = expires instanceof Date ? expires : expires.absoluteExpiresAt;
  (await cookies()).set(sessionCookieName(), token, sessionCookieOptions(expiresAt));
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).set(sessionCookieName(), '', {
    ...sessionCookieOptions(new Date(0)),
    maxAge: 0,
  });
}

/** Beendet die Session, die das Cookie des aktuellen Requests benennt – ohne Audit-Eintrag. */
export async function dropCurrentSession(): Promise<ValidatedSession | null> {
  const token = await readSessionToken();
  if (!token) return null;
  const found = await findSessionByTokenHash(hashSessionToken(token));
  if (!found) return null;
  await deleteSession(found.session.id);
  return { session: toInfo(found.session), user: toUser(found) };
}

/**
 * Setzt das Cookie für ein bereits ausgestelltes Token (aus `sessionService.create()` bzw.
 * `rotate()`) und beendet dabei die Session, die das Cookie bisher benannte. Für Aufrufer, die
 * die Session selbst anlegen (Entra-Callback, Einladung); sonst {@link createSession}.
 */
export async function installSessionCookie(token: string, expiresAt: Date): Promise<void> {
  const previous = await readSessionToken();
  if (previous && previous !== token) {
    const found = await findSessionByTokenHash(hashSessionToken(previous));
    if (found) await deleteSession(found.session.id);
  }
  await setSessionCookie(token, expiresAt);
}

/**
 * Schnittstelle für alle Login-Wege (Passwort, Entra, Einladung): erzeugt eine Session für den
 * bereits authentifizierten Benutzer und setzt das Cookie.
 *
 * Schutz vor Session-Fixation: Ein vom Browser mitgebrachtes Token wird nie übernommen. Die
 * dazugehörige Session wird beendet, das neue Token entsteht serverseitig aus 32 Byte Zufall.
 *
 * Der Aufrufer hat vorher geprüft, dass das Konto aktiv ist; `validate()` prüft es bei jedem
 * Request erneut. Nur in Server Actions und Route Handlers aufrufbar.
 */
export async function createSession(input: CreateSessionInput): Promise<SessionInfo> {
  const { token, session } = await sessionService.create(input);
  await installSessionCookie(token, session.absoluteExpiresAt);
  return session;
}

/** Neues Token für dieselbe Session samt Cookie (2FA-Abschluss, Passwortwechsel). */
export async function rotateSessionCookie(sessionId: number): Promise<SessionInfo> {
  const { token, session } = await sessionService.rotate(sessionId);
  await setSessionCookie(token, session);
  return session;
}
