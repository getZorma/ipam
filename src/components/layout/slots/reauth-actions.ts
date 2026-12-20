'use server';
/**
 * Step-up (Re-Auth) für den Dialog-Slot (AP-B3): lokale Konten bestätigen mit Passwort
 * (+ TOTP bzw. Recovery-Code, falls eingerichtet). Die Prüfung macht `loginService.reauthenticate()`
 * (AP-B1), der bei Erfolg `sessions.reauth_at` setzt. Entra-Konten nutzen stattdessen
 * `/api/auth/entra/start?reauth=1`.
 */
import { z } from 'zod';
import { loginService } from '@/server/auth/login-service';
import { RATE_LIMITS } from '@/server/contracts/auth';
import { authedAction } from '@/server/http';

export const reauthenticateAction = authedAction(
  {
    permission: null,
    input: z.strictObject({
      password: z.string().min(1).max(1024),
      code: z.string().trim().max(32).optional(),
    }),
    rateLimit: RATE_LIMITS.loginAccount,
    allowDuringMaintenance: true,
  },
  async ({ actor, meta }, input) =>
    loginService.reauthenticate(
      actor,
      { password: input.password, ...(input.code ? { code: input.code } : {}) },
      meta,
    ),
);
