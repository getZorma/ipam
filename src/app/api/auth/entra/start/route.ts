/**
 * `GET /api/auth/entra/start` – startet den OIDC-Login (Auth-Code + PKCE). Besitzer: AP-B2.
 *
 *   ?returnTo=/pfad      Rücksprung nach dem Login (nur relative Pfade)
 *   ?loginHint=a@b.de    an Entra weitergereicht
 *   ?reauth=1            Step-up (`prompt=login&max_age=0`) für die aktuelle Session
 *   ?link=1              Microsoft-Konto mit dem angemeldeten Konto verknüpfen (Step-up ≤ 5 min)
 *
 * Ohne aktive Entra-Konfiguration geht es zurück zur Login-Seite.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getActor } from '@/server/authz/actor';
import { requireRecentAuth } from '@/server/auth/context';
import { setOidcStateCookie } from '@/server/auth/entra/cookies';
import { entraService } from '@/server/auth/entra-service';
import { getEnv } from '@/server/config/env';
import { isAppError } from '@/server/errors';
import { publicApi } from '@/server/http';

export const dynamic = 'force-dynamic';

const querySchema = z.object({
  returnTo: z.string().max(2048).optional(),
  loginHint: z.string().trim().max(254).optional(),
  reauth: z.literal('1').optional(),
  link: z.literal('1').optional(),
});

const redirectTo = (path: string) =>
  NextResponse.redirect(new URL(path, getEnv().BASE_URL), { status: 303 });

export const GET = publicApi({ query: querySchema }, async ({ query }) => {
  let linkUserId: number | undefined;
  if (query.reauth || query.link) {
    const actor = await getActor();
    if (!actor || actor.authMethod === 'api_token') return redirectTo('/login');
    if (query.link) {
      try {
        // Verknüpfen nur aus eingeloggter Session mit frischer Anmeldung (B §1.4).
        requireRecentAuth(actor, 5);
      } catch {
        return redirectTo('/account/security?entraError=reauth_required');
      }
      linkUserId = actor.userId;
    }
  }
  try {
    const { redirectUrl, stateCookie } = await entraService.startLogin({
      returnTo: query.returnTo,
      loginHint: query.loginHint,
      reauth: query.reauth === '1',
      linkUserId,
    });
    await setOidcStateCookie(stateCookie);
    return NextResponse.redirect(redirectUrl, { status: 303 });
  } catch (error) {
    if (isAppError(error) && error.code === 'not_found')
      return redirectTo('/login?error=entra_unavailable');
    throw error;
  }
});
