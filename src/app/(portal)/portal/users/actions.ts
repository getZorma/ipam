'use server';

import { z } from 'zod';
import {
  createCustomerUserInputSchema,
  idSchema,
  setCustomerUserRoleInputSchema,
} from '@/server/contracts';
import { authedAction } from '@/server/http';
import { userService } from '@/server/services/user';

/** Portal-Aktionen des Kunde-Admins: nur Zielgruppe `customer`, Recht im Kunden-Scope. */
const base = { permission: 'customer_user.manage', audience: 'customer' } as const;

export const createPortalUserAction = authedAction(
  { ...base, input: createCustomerUserInputSchema },
  ({ actor }, input) => userService.createCustomerUser(actor, input),
);

export const setPortalUserRoleAction = authedAction(
  {
    ...base,
    input: z.strictObject({ userId: idSchema, ...setCustomerUserRoleInputSchema.shape }),
  },
  ({ actor }, { userId, ...input }) => userService.setCustomerUserRole(actor, userId, input),
);

export const setPortalUserStatusAction = authedAction(
  {
    ...base,
    input: z.strictObject({ userId: idSchema, status: z.enum(['active', 'disabled']) }),
  },
  ({ actor }, { userId, status }) => userService.setCustomerUserStatus(actor, userId, status),
);
