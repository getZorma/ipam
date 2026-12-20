'use server';

import { z } from 'zod';
import {
  createUserInputSchema,
  idSchema,
  setUserRolesInputSchema,
  updateUserInputSchema,
} from '@/server/contracts';
import { totpService } from '@/server/auth/totp-service';
import { authedAction } from '@/server/http';
import { userService } from '@/server/services/user';

const permission = ['user.manage', 'customer_user.manage'] as const;
const idInput = z.strictObject({ id: idSchema });

export const createUserAction = authedAction(
  { permission, audience: 'staff', input: createUserInputSchema },
  ({ actor }, input) => userService.create(actor, input),
);

export const updateUserAction = authedAction(
  {
    permission,
    audience: 'staff',
    input: z.strictObject({ id: idSchema, data: updateUserInputSchema }),
  },
  ({ actor }, { id, data }) => userService.update(actor, id, data),
);

export const setUserRolesAction = authedAction(
  {
    permission,
    audience: 'staff',
    input: z.strictObject({ id: idSchema, ...setUserRolesInputSchema.shape }),
  },
  ({ actor }, { id, roles }) => userService.setRoles(actor, id, { roles }),
);

export const deleteUserAction = authedAction(
  { permission, audience: 'staff', input: idInput },
  async ({ actor }, { id }) => {
    await userService.remove(actor, id);
    return { id };
  },
);

export const resendInviteAction = authedAction(
  { permission, audience: 'staff', input: idInput },
  ({ actor }, { id }) => userService.resendInvite(actor, id),
);

/** 2FA zurücksetzen (verlorenes Gerät). `totpService` prüft Recht, Sichtbarkeit und Re-Auth selbst. */
export const resetTotpAction = authedAction(
  { permission, audience: 'staff', input: idInput },
  async ({ actor }, { id }) => {
    await totpService.adminReset(actor, id);
    return { id };
  },
);
