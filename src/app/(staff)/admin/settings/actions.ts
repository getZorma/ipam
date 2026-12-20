'use server';

import { z } from 'zod';
import { authPolicySchema } from '@/server/contracts/system';
import { authedAction } from '@/server/http';
import { systemSettingsService } from '@/server/services/system-settings';
import { emailSchema } from '@/server/contracts/common';

const base = { permission: 'system.settings', audience: 'staff' } as const;

/** 2FA-Richtlinie für Betreiber (Standard: aus). */
export const updateAuthPolicyAction = authedAction(
  { ...base, input: z.strictObject({ authPolicy: authPolicySchema }) },
  ({ actor }, input) => systemSettingsService.update(actor, input),
);

/** SMTP-Test: Verbindung prüfen und eine Test-E-Mail senden. */
export const sendTestMailAction = authedAction(
  { ...base, input: z.strictObject({ to: emailSchema }) },
  ({ actor }, input) => systemSettingsService.sendTestMail(actor, input.to),
);
