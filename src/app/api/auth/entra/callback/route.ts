/**
 * `GET /api/auth/entra/callback` – OIDC-Callback. Besitzer: AP-B2.
 * Prüft state/nonce/PKCE/Token (im Service), setzt die Session und leitet weiter.
 */
import { NextResponse } from 'next/server';
import { clearOidcStateCookie, readOidcStateCookie } from '@/server/auth/entra/cookies';
import { entraService } from '@/server/auth/entra-service';
import { getEnv } from '@/server/config/env';
import type { EntraCallbackResult } from '@/server/contracts/auth';
import { publicApi } from '@/server/http';

export const dynamic = 'force-dynamic';

function targetFor(result: EntraCallbackResult): string {
  switch (result.status) {
    case 'ok':
      return result.redirectTo;
    case 'no_access':
    case 'account_exists':
    case 'disabled':
      return `/no-access?reason=${result.status}`;
    case 'error':
      // Fehler beim Verknüpfen/Step-up gehören zurück auf die Kontoseite.
      if (result.code.startsWith('link_') || result.code.startsWith('reauth_')) {
        return `/account/security?entraError=${encodeURIComponent(result.code)}`;
      }
      return `/no-access?reason=error&code=${encodeURIComponent(result.code)}`;
  }
}

export const GET = publicApi({}, async ({ request, meta }) => {
  const stateCookie = await readOidcStateCookie();
  // Der State ist einmalig – unabhängig vom Ergebnis.
  await clearOidcStateCookie();
  const result = await entraService.handleCallback(request.nextUrl.searchParams, stateCookie, meta);
  return NextResponse.redirect(new URL(targetFor(result), getEnv().BASE_URL), { status: 303 });
});
