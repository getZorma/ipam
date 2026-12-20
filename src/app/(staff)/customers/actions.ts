'use server';

import { z } from 'zod';
import { createCustomerInputSchema, idSchema } from '@/server/contracts';
import { authedAction } from '@/server/http';
import { customerPatchSchema, customerService } from '@/server/services/customer';

const idInput = z.strictObject({ id: idSchema });

export const createCustomerAction = authedAction(
  { permission: 'customer.write', audience: 'staff', input: createCustomerInputSchema },
  ({ actor }, input) => customerService.create(actor, input),
);

export const updateCustomerAction = authedAction(
  {
    permission: 'customer.write',
    audience: 'staff',
    input: z.strictObject({ id: idSchema, data: customerPatchSchema }),
  },
  ({ actor }, { id, data }) => customerService.update(actor, id, data),
);

export const deleteCustomerAction = authedAction(
  { permission: 'customer.delete', audience: 'staff', input: idInput },
  async ({ actor }, { id }) => {
    await customerService.remove(actor, id);
    return { id };
  },
);

export const restoreCustomerAction = authedAction(
  { permission: 'customer.delete', audience: 'staff', input: idInput },
  ({ actor }, { id }) => customerService.restore(actor, id),
);
