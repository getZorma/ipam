/**
 * Cookies des Entra-Flows. Besitzer: AP-B2.
 *
 * - State-Cookie `__Host-ipam_oidc` (10 min, verschlüsselt): state, nonce, PKCE-Verifier.
 * - Session-Cookie `__Host-ipam_session` nach erfolgreichem Login.
 *
 * Ohne TLS (Entwicklung, `BASE_URL` mit http) ist das `__Host-`-Präfix nicht nutzbar; dann
 * gelten die `*_DEV`-Namen aus dem Vertrag.
 *
 * HINWEIS Welle 3: Das Setzen des Session-Cookies gehört fachlich zu AP-B1. Sobald B1 einen
 * gemeinsamen Helfer bereitstellt, ruft {@link setSessionCookie} nur noch diesen auf.
 */
import 'server-only';
import { cookies } from 'next/headers';
import { getEnv } from '../../config/env';
import {
  OIDC_STATE_COOKIE,
  OIDC_STATE_COOKIE_DEV,
  SESSION_COOKIE,
  SESSION_COOKIE_DEV,
} from '../../contracts/auth';

export const OIDC_STATE_MAX_AGE_SECONDS = 600;

export function isSecureContext(): boolean {
  return new URL(getEnv().BASE_URL).protocol === 'https:';
}

export function oidcStateCookieName(): string {
  return isSecureContext() ? OIDC_STATE_COOKIE : OIDC_STATE_COOKIE_DEV;
}

export function sessionCookieName(): string {
  return isSecureContext() ? SESSION_COOKIE : SESSION_COOKIE_DEV;
}

export async function readOidcStateCookie(): Promise<string | undefined> {
  return (await cookies()).get(oidcStateCookieName())?.value;
}

export async function setOidcStateCookie(value: string): Promise<void> {
  (await cookies()).set(oidcStateCookieName(), value, {
    httpOnly: true,
    secure: isSecureContext(),
    // Lax: der Callback ist eine Top-Level-Navigation (GET) von login.microsoftonline.com.
    sameSite: 'lax',
    path: '/',
    maxAge: OIDC_STATE_MAX_AGE_SECONDS,
  });
}

export async function clearOidcStateCookie(): Promise<void> {
  (await cookies()).set(oidcStateCookieName(), '', {
    httpOnly: true,
    secure: isSecureContext(),
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
}

/** Session-Cookie nach Entra-Login bzw. Einladung (Token aus `sessionService.create()`). */
export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(sessionCookieName(), token, {
    httpOnly: true,
    secure: isSecureContext(),
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}
