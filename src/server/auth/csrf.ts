/**
 * CSRF-Schutz (Plan B §1.5): SameSite=Lax-Cookie + Herkunftsprüfung – Besitzer AP-B1.
 *
 * - Route Handler: `assertSameOrigin()` für alle nicht-sicheren Methoden. Bearer-Requests sind
 *   CSRF-frei (der Browser schickt das Token nie von selbst mit; ein fremder Ursprung kann den
 *   Header ohne CORS-Freigabe nicht setzen – die App gibt keine).
 * - Server Actions: Next.js vergleicht `Origin` und Host selbst (`serverActions.allowedOrigins`
 *   = Host von `BASE_URL`); `assertActionOrigin()` prüft zusätzlich gegen `BASE_URL`.
 * - Rücksprungziele (`returnTo`) nur als relativer Pfad.
 */
import 'server-only';
import { getEnv } from '../config/env';
import { ForbiddenError } from '../errors';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Cookie, in dem `src/proxy.ts` das Ziel vor der Weiterleitung zum Login ablegt. */
export const RETURN_TO_COOKIE = 'ipam_return_to';

const csrfFailed = () => new ForbiddenError({ code: 'csrf_failed' });

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * Erlaubte Herkünfte: die öffentliche URL. Außerhalb der Produktion zusätzlich der Host, unter
 * dem der Request ankam (Dev-Server auf anderem Port, Playwright).
 */
function allowedOrigins(requestOrigin: string | null): Set<string> {
  const env = getEnv();
  const allowed = new Set<string>();
  const base = originOf(env.BASE_URL);
  if (base) allowed.add(base);
  if (env.NODE_ENV !== 'production' && requestOrigin) allowed.add(requestOrigin);
  return allowed;
}

function checkOrigin(
  origin: string | null,
  fetchSite: string | null,
  requestOrigin: string | null,
  options: { allowMissingOrigin: boolean },
): void {
  // `none` = vom Benutzer ausgelöste Navigation (Adresszeile, Lesezeichen).
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') throw csrfFailed();
  if (!origin) {
    // Ohne Origin nur zulassen, wenn der Browser `same-origin` bestätigt hat.
    if (fetchSite === 'same-origin' || options.allowMissingOrigin) return;
    throw csrfFailed();
  }
  // `Origin: null` (sandboxed iframe, datenschutzbedingte Umleitung) ist nie die eigene Herkunft.
  const normalized = origin === 'null' ? null : originOf(origin);
  if (!normalized || !allowedOrigins(requestOrigin).has(normalized)) throw csrfFailed();
}

/** @throws ForbiddenError (`csrf_failed`) */
export function assertSameOrigin(request: Request): void {
  if (SAFE_METHODS.has(request.method)) return;
  // Bearer-Tokens werden nicht automatisch vom Browser mitgeschickt.
  if (request.headers.get('authorization')?.startsWith('Bearer ')) return;
  checkOrigin(
    request.headers.get('origin'),
    request.headers.get('sec-fetch-site'),
    originOf(request.url),
    { allowMissingOrigin: false },
  );
}

/**
 * Herkunftsprüfung für Server Actions anhand der Request-Header. Ein fehlender `Origin` wird
 * hingenommen (Next.js lässt solche Requests ebenfalls zu; ohne den nur per Skript setzbaren
 * Header `Next-Action` erreicht ein fremdes Formular die Action ohnehin nicht) – ein
 * vorhandener muss zur öffentlichen URL passen.
 *
 * @throws ForbiddenError (`csrf_failed`)
 */
export function assertActionOrigin(headerList: Headers): void {
  const host = headerList.get('x-forwarded-host')?.split(',')[0]?.trim() ?? headerList.get('host');
  const proto = headerList.get('x-forwarded-proto')?.split(',')[0]?.trim() ?? 'http';
  checkOrigin(
    headerList.get('origin'),
    headerList.get('sec-fetch-site'),
    host ? originOf(`${proto}://${host}`) : null,
    { allowMissingOrigin: true },
  );
}

/** Nur relative Pfade als Rücksprungziel (kein Open Redirect). */
export function safeReturnTo(returnTo: string | null | undefined, fallback = '/'): string {
  if (!returnTo || !returnTo.startsWith('/') || returnTo.startsWith('//')) return fallback;
  if (returnTo.includes('\\') || /[\r\n]/.test(returnTo)) return fallback;
  return returnTo;
}
