'use server';
/**
 * Server Actions für `/admin/auth` (AP-B2). Recht `system.settings`; der Step-up (≤ 5 min)
 * wird im Service geprüft – die Oberfläche reagiert auf `reauth_required` mit dem Dialog.
 */
import { z } from 'zod';
import { entraService } from '@/server/auth/entra-service';
import { idSchema } from '@/server/contracts/common';
import { entraMappingInputSchema, entraProviderInputSchema } from '@/server/contracts/auth';
import { authedAction } from '@/server/http';

export const saveEntraProviderAction = authedAction(
  { permission: 'system.settings', audience: 'staff', input: entraProviderInputSchema },
  async ({ actor }, input) => entraService.saveProvider(actor, input),
);

export const createEntraMappingAction = authedAction(
  { permission: 'system.settings', audience: 'staff', input: entraMappingInputSchema },
  async ({ actor }, input) => entraService.createMapping(actor, input),
);

export const deleteEntraMappingAction = authedAction(
  {
    permission: 'system.settings',
    audience: 'staff',
    input: z.strictObject({ id: idSchema }),
  },
  async ({ actor }, input) => entraService.deleteMapping(actor, input.id),
);
