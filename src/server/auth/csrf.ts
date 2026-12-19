/**
 * CSRF-Schutz für Route Handler mit Cookie-Authentifizierung (Plan B §1.5):
 * SameSite=Lax + Origin-Prüfung. Bearer-Requests sind CSRF-frei. Server Actions prüft Next.js
 * selbst (`serverActions.allowedOrigins` = Host von `BASE_URL`).
 * Grundfassung aus AP-00; Besitzer AP-B1.
 */
import 'server-only';
import { getEnv } from '../config/env';
import { ForbiddenError } from '../errors';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** @throws ForbiddenError (`csrf_failed`) */
export function assertSameOrigin(request: Request): void {
  if (SAFE_METHODS.has(request.method)) return;
  // Bearer-Tokens werden nicht automatisch vom Browser mitgeschickt.
  if (request.headers.get('authorization')?.startsWith('Bearer ')) return;

  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    throw new ForbiddenError({ code: 'csrf_failed' });
  }
  const origin = request.headers.get('origin');
  if (!origin) {
    // Ohne Origin nur zulassen, wenn der Browser `same-origin` bestätigt hat.
    if (fetchSite === 'same-origin') return;
    throw new ForbiddenError({ code: 'csrf_failed' });
  }
  const allowed = new Set([new URL(getEnv().BASE_URL).origin]);
  if (getEnv().NODE_ENV !== 'production') allowed.add(new URL(request.url).origin);
  if (!allowed.has(origin)) throw new ForbiddenError({ code: 'csrf_failed' });
}

/** Nur relative Pfade als Rücksprungziel (kein Open Redirect). */
export function safeReturnTo(returnTo: string | null | undefined, fallback = '/'): string {
  if (!returnTo || !returnTo.startsWith('/') || returnTo.startsWith('//')) return fallback;
  if (returnTo.includes('\\') || /[\r\n]/.test(returnTo)) return fallback;
  return returnTo;
}
