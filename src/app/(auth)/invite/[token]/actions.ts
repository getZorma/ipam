'use server';
/** Einladung annehmen (AP-B3) – ohne Anmeldung, Token aus dem Einmal-Link. */
import { accountService } from '@/server/auth/account-service';
import { RATE_LIMITS, setPasswordInputSchema } from '@/server/contracts/auth';
import { publicAction } from '@/server/http';

export const acceptInviteAction = publicAction(
  { input: setPasswordInputSchema, rateLimit: RATE_LIMITS.loginIp },
  async ({ meta }, input) => accountService.acceptInvite(input, meta),
);
