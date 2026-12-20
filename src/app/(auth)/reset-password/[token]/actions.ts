'use server';
/** Passwort per Einmal-Link zurücksetzen (AP-B3) – ohne Anmeldung. */
import { accountService } from '@/server/auth/account-service';
import { RATE_LIMITS, setPasswordInputSchema } from '@/server/contracts/auth';
import { publicAction } from '@/server/http';

export const resetPasswordAction = publicAction(
  { input: setPasswordInputSchema, rateLimit: RATE_LIMITS.loginIp },
  async ({ meta }, input) => accountService.resetPassword(input, meta),
);
