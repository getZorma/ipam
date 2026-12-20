'use server';

import { cookies } from 'next/headers';
import { RETURN_TO_COOKIE } from '@/server/auth/csrf';
import { loginService } from '@/server/auth/login-service';
import {
  type LoginResult,
  loginInputSchema,
  secondFactorInputSchema,
} from '@/server/contracts/auth';
import { publicAction } from '@/server/http/wrappers';

/** Das vom Proxy gemerkte Rücksprungziel gilt nur für eine Anmeldung. */
async function forgetReturnTo(result: LoginResult): Promise<LoginResult> {
  if (result.status !== 'failed' && result.status !== 'mfa_required') {
    (await cookies()).delete(RETURN_TO_COOKIE);
  }
  return result;
}

/** Lokaler Login. Antwortet bei jedem Fehlschlag gleich (keine Konten-Enumeration). */
export const loginAction = publicAction({ input: loginInputSchema }, async ({ meta }, input) =>
  forgetReturnTo(await loginService.loginWithPassword(input, meta)),
);

/** Zweiter Faktor für den laufenden Login-Vorgang (`mfa_pending`). */
export const verifySecondFactorAction = publicAction(
  { input: secondFactorInputSchema },
  async ({ meta }, input) => forgetReturnTo(await loginService.verifySecondFactor(input, meta)),
);
