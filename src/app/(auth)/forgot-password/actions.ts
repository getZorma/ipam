'use server';
/** „Passwort vergessen“ (AP-B3): antwortet immer gleich; Rate-Limit im Service (still). */
import { accountService } from '@/server/auth/account-service';
import { forgotPasswordInputSchema } from '@/server/contracts/auth';
import { publicAction } from '@/server/http';

export const requestPasswordResetAction = publicAction(
  { input: forgotPasswordInputSchema },
  async ({ meta }, input) => {
    await accountService.requestPasswordReset(input.email, meta);
    return { sent: true as const };
  },
);
