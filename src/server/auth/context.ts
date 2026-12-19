/**
 * Auth-Kontext eines Requests (Plan B §1.9, Gesamtplan §3) – Besitzer AP-B1.
 *
 * AP-00 liefert die Signaturen und eine Dev-Attrappe (dev-auth.ts). AP-B1 implementiert:
 * Session-Cookie (`__Host-ipam_session`) → `sessionService.validate()`, alternativ
 * `Authorization: Bearer ipam_pat_…` → `apiTokenService.authenticate()`.
 */
import 'server-only';
import { cookies, headers } from 'next/headers';
import { cache } from 'react';
import type { AuthContext } from '../contracts/auth';
import { NotImplementedError, ReauthRequiredError, UnauthenticatedError } from '../errors';
import { requestMetaFromHeaders } from '../http/request-meta';
import { DEV_ACTOR_COOKIE, DEV_ACTOR_HEADER, devAuthContext, isDevAuthEnabled } from './dev-auth';

/**
 * Authentifiziert den aktuellen Request. `null` = nicht angemeldet.
 * Je Request gecacht; nutzbar in Server Components, Server Actions und Route Handlers.
 * Sessions im Zustand `mfa_pending` gelten als nicht angemeldet.
 */
export const getAuthContext = cache(async (): Promise<AuthContext | null> => {
  const headerList = await headers();
  if (isDevAuthEnabled()) {
    const cookieStore = await cookies();
    const spec =
      cookieStore.get(DEV_ACTOR_COOKIE)?.value ??
      headerList.get(DEV_ACTOR_HEADER) ??
      process.env.IPAM_DEV_ACTOR;
    return spec
      ? devAuthContext(decodeURIComponent(spec), requestMetaFromHeaders(headerList))
      : null;
  }
  throw new NotImplementedError('AP-B1', 'getAuthContext');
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
