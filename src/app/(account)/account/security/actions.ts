'use server';
/**
 * Server Actions der Seite `/account/security` (AP-B3). Alle wirken nur auf das eigene Konto;
 * IDs aus dem Client werden nur zum Auswählen eigener Objekte verwendet (Service prüft).
 * Re-Auth ≤ 5 min prüfen die Services (2FA deaktivieren, Codes, Tokens, E-Mail, Entra lösen).
 */
import { z } from 'zod';
import { accountService, revokeOwnSession } from '@/server/auth/account-service';
import { apiTokenService } from '@/server/auth/api-token-service';
import { entraService } from '@/server/auth/entra-service';
import { totpService } from '@/server/auth/totp-service';
import {
  changePasswordInputSchema,
  createApiTokenInputSchema,
  totpCodeInputSchema,
} from '@/server/contracts/auth';
import { emailSchema, idSchema } from '@/server/contracts/common';
import { authedAction } from '@/server/http';

const empty = z.strictObject({});

export const changePasswordAction = authedAction(
  { permission: null, input: changePasswordInputSchema },
  async ({ actor }, input) => accountService.changePassword(actor, input),
);

export const requestEmailChangeAction = authedAction(
  { permission: null, input: z.strictObject({ email: emailSchema }) },
  async ({ actor }, input) => accountService.requestEmailChange(actor, input.email),
);

// `allowDuringMfaSetup`: Bei erzwungenem 2FA ist die Session bis zur Einrichtung auf genau
// diese beiden Vorgänge beschränkt (AP-B1, `withApi`/`authedAction`).
export const beginTotpSetupAction = authedAction(
  { permission: null, input: empty, allowDuringMfaSetup: true },
  async ({ actor }) => totpService.beginSetup(actor),
);

export const confirmTotpSetupAction = authedAction(
  { permission: null, input: totpCodeInputSchema, allowDuringMfaSetup: true },
  async ({ actor }, input) => totpService.confirmSetup(actor, input.code),
);

export const disableTotpAction = authedAction(
  { permission: null, input: empty },
  async ({ actor }) => totpService.disable(actor),
);

export const regenerateRecoveryCodesAction = authedAction(
  { permission: null, input: empty },
  async ({ actor }) => totpService.regenerateRecoveryCodes(actor),
);

export const createApiTokenAction = authedAction(
  { permission: null, input: createApiTokenInputSchema },
  async ({ actor }, input) => apiTokenService.create(actor, input),
);

export const revokeApiTokenAction = authedAction(
  { permission: null, input: z.strictObject({ id: idSchema }) },
  async ({ actor }, input) => apiTokenService.revoke(actor, input.id),
);

export const revokeSessionAction = authedAction(
  { permission: null, input: z.strictObject({ id: idSchema }) },
  async ({ actor }, input) => revokeOwnSession(actor, input.id),
);

export const unlinkEntraAction = authedAction(
  { permission: null, input: empty },
  async ({ actor }) => entraService.unlinkIdentity(actor, 'entra'),
);

/** Verknüpfen startet per Redirect; vorher frische Anmeldung (Step-up-Dialog). */
export const prepareEntraLinkAction = authedAction(
  { permission: null, input: empty, recentAuthMinutes: 5 },
  async () => ({ url: '/api/auth/entra/start?link=1' }),
);
