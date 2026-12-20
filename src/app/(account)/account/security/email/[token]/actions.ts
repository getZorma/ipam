'use server';
/** Neue E-Mail-Adresse bestätigen (AP-B3). */
import { z } from 'zod';
import { accountService } from '@/server/auth/account-service';
import { authedAction } from '@/server/http';

export const confirmEmailChangeAction = authedAction(
  { permission: null, input: z.strictObject({ token: z.string().min(20).max(256) }) },
  async (_ctx, input) => accountService.confirmEmailChange(input.token),
);
