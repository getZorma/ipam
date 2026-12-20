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
 * das Cookie zurück (sonst wäre die CSRF-Ausnahme für Bearer-Requests umgehbar).
 */
import 'server-only';
import { cookies, headers } from 'next/headers';
import { cache } from 'react';
import { API_TOKEN_PREFIX, type AuthContext, type RequestMeta } from '../contracts/auth';
import { NotImplementedError, ReauthRequiredError, UnauthenticatedError } from '../errors';
import { requestMetaFromHeaders } from '../http/request-meta';
import { logger } from '../log';
import { apiTokenService } from './api-token-service';
import { DEV_ACTOR_COOKIE, DEV_ACTOR_HEADER, devAuthContext, isDevAuthEnabled } from './dev-auth';
import { sessionCookieName, sessionService } from './session-service';

/** Was ein Request zur Authentifizierung mitbringt – von `next/headers` entkoppelt (Tests). */
export interface RequestCredentials {
  /** Wert des Headers `Authorization`. */
  authorization: string | null;
  /** Wert des Session-Cookies. */
  sessionToken: string | null;
  /** Dev-Attrappe: Spezifikation aus Cookie, Header oder `IPAM_DEV_ACTOR`. */
  devActor: string | null;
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
      return {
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

/**
 * Step-up (Plan B §1.1, Gesamtplan §3): verlangt, dass die letzte (Re-)Authentifizierung
 * höchstens `maxAgeMinutes` zurückliegt – Pflicht bei Gateway-Änderungen in „Netz bearbeiten“
 * (≤ 15 min) und beim Web-Updater (≤ 5 min). Wirft `ReauthRequiredError`; die Oberfläche
 * öffnet daraufhin den Step-up-Dialog (AP-B3) und wiederholt die Aktion.
 *
 * API-Tokens können nicht re-authentifizieren und scheitern hier immer; Systemakteure
 * (`authMethod = 'system'`) sind ausgenommen.
 */
export function requireRecentAuth(
  subject: { authMethod: string; reauthAt: Date | null },
  maxAgeMinutes: number,
  now: Date = new Date(),
): void {
  if (subject.authMethod === 'system') return;
  if (subject.authMethod === 'api_token' || !subject.reauthAt) {
    throw new ReauthRequiredError(maxAgeMinutes);
  }
  if (now.getTime() - subject.reauthAt.getTime() > maxAgeMinutes * 60_000) {
    throw new ReauthRequiredError(maxAgeMinutes);
  }
}
