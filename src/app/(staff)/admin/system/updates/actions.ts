'use server';

import { z } from 'zod';
import {
  UPDATE_REAUTH_MINUTES,
  rollbackInputSchema,
  startUpdateInputSchema,
} from '@/server/contracts/system';
import { RATE_LIMITS } from '@/server/contracts/auth';
import { authedAction } from '@/server/http';
import { updateService } from '@/server/services/update';

const base = { permission: 'system.update', audience: 'staff' } as const;
const reauth = { ...base, recentAuthMinutes: UPDATE_REAUTH_MINUTES } as const;

/** Update starten: Recht `system.update`, Re-Auth ≤ 5 min, Zielversion eingetippt. */
export const startUpdateAction = authedAction(
  { ...reauth, input: startUpdateInputSchema },
  ({ actor }, input) => updateService.start(actor, input),
);

export const rollbackAction = authedAction(
  { ...reauth, input: rollbackInputSchema, rateLimit: RATE_LIMITS.backupCreate },
  ({ actor }, input) => updateService.rollback(actor, input),
);

export const startBackupAction = authedAction(
  { ...reauth, input: z.strictObject({}), rateLimit: RATE_LIMITS.backupCreate },
  ({ actor }) => updateService.startBackup(actor),
);

/** Kanal-Index jetzt abrufen (höchstens 1×/min). */
export const checkNowAction = authedAction(
  { ...base, input: z.strictObject({}), rateLimit: RATE_LIMITS.updateCheck },
  ({ actor }) => updateService.checkNow(actor),
);
