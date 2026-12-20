/**
 * Auth-Kontext eines Requests (Plan B §1.9, Gesamtplan §3) – Besitzer AP-B1.
 *
 * Reihenfolge:
 *   1. `Authorization: Bearer ipam_pat_…`  → `apiTokenService.authenticate()` (AP-B3)
 *   2. Session-Cookie                       → `sessionService.validateWithUser()`
 *   3. Dev-Attrappe (nur `IPAM_DEV_AUTH=1` außerhalb der Produktion) als Rückfall
 *
 * Eine echte Session hat immer Vorrang vor der Dev-Attrappe. Ein Request mit Bearer-Header
 * wird ausschließlich über das Token authentifiziert – ein ungültiges Token fällt nicht auf
 * das Cookie zurück (sonst wäre die CSRF-Ausnahme für Bearer-Requests umgehbar). Das
 * Rate-Limit des Tokens (`RateLimitedError`) wird durchgereicht und erscheint als 429.
 *
 * Erzwungenes 2FA ohne Einrichtung: Ist 2FA für das Konto erzwungen (Kunde bzw.
 * Betreiber-Richtlinie), aber noch nicht eingerichtet, gilt die Passwort-Session als
 * eingeschränkt ({@link requiresMfaSetup}). Die Wrapper lassen dann nur die Einrichtung zu,
 * der Actor erhält keine Rollen (siehe `authz/actor.ts`).
 */
import 'server-only';
import { cookies, headers } from 'next/headers';
import { cache } from 'react';
import { API_TOKEN_PREFIX, type AuthContext, type RequestMeta } from '../contracts/auth';
import { NotImplementedError, UnauthenticatedError } from '../errors';
import { requestMetaFromHeaders } from '../http/request-meta';
import { logger } from '../log';
import { apiTokenService } from './api-token-service';
import { DEV_ACTOR_COOKIE, DEV_ACTOR_HEADER, devAuthContext, isDevAuthEnabled } from './dev-auth';
import { type SessionUser, sessionCookieName, sessionService } from './session-service';
import { totpService } from './totp-service';

/** Was ein Request zur Authentifizierung mitbringt – von `next/headers` entkoppelt (Tests). */
export interface RequestCredentials {
  /** Wert des Headers `Authorization`. */
  authorization: string | null;
  /** Wert des Session-Cookies. */
  sessionToken: string | null;
  /** Dev-Attrappe: Spezifikation aus Cookie, Header oder `IPAM_DEV_ACTOR`. */
  devActor: string | null;
}

/** Wohin eine eingeschränkte Session geleitet wird (Seite von AP-B3). */
export const MFA_SETUP_PATH = '/account/security?setup=totp';

/**
 * Kontexte, deren Konto 2FA erst einrichten muss. Bewusst kein Feld des Vertragstyps
 * `AuthContext` (geteilte Datei) – der Zustand hängt am Objekt des aktuellen Requests.
 */
const mfaSetupPending = new WeakSet<AuthContext>();

/** Muss das Konto dieses Kontexts 2FA erst einrichten, bevor es weiterarbeiten darf? */
export function requiresMfaSetup(context: AuthContext): boolean {
  return mfaSetupPending.has(context);
}

const MFA_POLICY_CACHE_MS = 10_000;
const mfaPolicyCache = new Map<string, { required: boolean; expires: number }>();

/** Nur für Tests: Richtlinien-Cache leeren. */
export function resetMfaPolicyCache(): void {
  mfaPolicyCache.clear();
}

/**
 * Erzwingt die Richtlinie 2FA für diese Benutzergruppe? Wird bei jedem Request einer
 * Passwort-Session ohne zweiten Faktor gefragt und deshalb kurz gecacht (je Benutzertyp
 * bzw. Kunde); eine geänderte Richtlinie greift nach spätestens 10 s.
 */
async function isMfaRequired(user: Pick<SessionUser, 'type' | 'customerId'>): Promise<boolean> {
  const key = `${user.type}:${user.customerId ?? '-'}`;
  const now = Date.now();
  const cached = mfaPolicyCache.get(key);
  if (cached && cached.expires > now) return cached.required;
  const required = await totpService.isRequiredFor({
    type: user.type,
    customerId: user.customerId,
  });
  mfaPolicyCache.set(key, { required, expires: now + MFA_POLICY_CACHE_MS });
  return required;
}

/** 2FA erzwungen, aber (noch) nicht eingerichtet? Solange AP-B3 fehlt: nein. */
async function isMfaSetupPending(user: SessionUser): Promise<boolean> {
  try {
    if (!(await isMfaRequired(user))) return false;
    return !(await totpService.status(user.id)).enabled;
  } catch (error) {
    if (error instanceof NotImplementedError) return false;
    // Richtlinie nicht lesbar: lieber kein Zugriff als ein Zugriff ohne erzwungenen Faktor.
    throw error;
  }
}

const BEARER_SCHEME = /^Bearer(\s|$)/i;
const BEARER = /^Bearer\s+(\S+)\s*$/i;

/**
 * Authentifiziert anhand der Zugangsdaten eines Requests. `null` = nicht angemeldet.
 * Sessions im Zustand `mfa_pending` gelten als nicht angemeldet.
 */
export async function authenticateRequest(
  credentials: RequestCredentials,
  meta: RequestMeta,
): Promise<AuthContext | null> {
  // Andere Schemata (z. B. Basic-Auth eines vorgeschalteten Proxys) betreffen die App nicht.
  if (credentials.authorization !== null && BEARER_SCHEME.test(credentials.authorization)) {
    const bearer = BEARER.exec(credentials.authorization)?.[1];
    if (!bearer || !bearer.startsWith(API_TOKEN_PREFIX)) return null;
    try {
      const context = await apiTokenService.authenticate(bearer, meta);
      // Ein Token-Kontext trägt nie Dev-Grants und nie eine Session.
      if (!context || context.authMethod !== 'api_token' || context.devGrants) return null;
      return context;
    } catch (error) {
      if (error instanceof NotImplementedError) return null; // AP-B3 noch nicht gemergt
      throw error;
    }
  }

  if (credentials.sessionToken) {
    const validated = await sessionService.validateWithUser(credentials.sessionToken);
    if (validated && validated.session.stage === 'active') {
      const { session, user } = validated;
      const context: AuthContext = {
        userId: user.id,
        userType: user.type,
        customerId: user.customerId,
        displayName: user.displayName,
        locale: user.locale,
        authMethod: session.authMethod,
        sessionId: session.id,
        mfa: session.mfaAt !== null,
        reauthAt: session.reauthAt,
        tokenScopes: null,
        readOnlyToken: false,
        requestId: meta.requestId,
        ip: meta.ip,
      };
      // Entra-Sessions bringen ihren zweiten Faktor über Conditional Access mit (B §1.2);
      // Sessions mit bestandenem TOTP sind ohnehin nicht betroffen.
      if (
        session.authMethod === 'password' &&
        session.mfaAt === null &&
        (await isMfaSetupPending(user))
      ) {
        mfaSetupPending.add(context);
      }
      return context;
    }
    // Ungültiges oder halbfertiges Cookie: nicht angemeldet – außer die Dev-Attrappe greift.
  }

  if (isDevAuthEnabled() && credentials.devActor) {
    try {
      return devAuthContext(decodeURIComponent(credentials.devActor), meta);
    } catch (error) {
      logger.warn({ err: error }, 'Ungültiger Dev-Akteur');
      return null;
    }
  }
  return null;
}

/**
 * Authentifiziert den aktuellen Request. `null` = nicht angemeldet.
 * Je Request gecacht; nutzbar in Server Components, Server Actions und Route Handlers.
 */
export const getAuthContext = cache(async (): Promise<AuthContext | null> => {
  const headerList = await headers();
  const cookieStore = await cookies();
  const devEnabled = isDevAuthEnabled();
  return authenticateRequest(
    {
      authorization: headerList.get('authorization'),
      sessionToken: cookieStore.get(sessionCookieName())?.value ?? null,
      devActor: devEnabled
        ? (cookieStore.get(DEV_ACTOR_COOKIE)?.value ??
          headerList.get(DEV_ACTOR_HEADER) ??
          process.env.IPAM_DEV_ACTOR ??
          null)
        : null,
    },
    requestMetaFromHeaders(headerList),
  );
});

/** Wie {@link getAuthContext}, wirft aber `UnauthenticatedError` (401). */
export async function requireAuthContext(): Promise<AuthContext> {
  const context = await getAuthContext();
  if (!context) throw new UnauthenticatedError();
  return context;
}

export { requireRecentAuth } from './recent-auth';
