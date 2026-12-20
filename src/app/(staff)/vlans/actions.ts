'use server';

import { z } from 'zod';
import { createVlanInputSchema, idSchema, updateVlanInputSchema } from '@/server/contracts';
import { authedAction } from '@/server/http';
import { vlanService } from '@/server/services/vlan';

const idInput = z.strictObject({ id: idSchema });

export const createVlanAction = authedAction(
  { permission: 'vlan.write', audience: 'staff', input: createVlanInputSchema },
  ({ actor }, input) => vlanService.create(actor, input),
);

export const updateVlanAction = authedAction(
  {
    permission: 'vlan.write',
    audience: 'staff',
    input: z.strictObject({ id: idSchema, data: updateVlanInputSchema }),
  },
  ({ actor }, { id, data }) => vlanService.update(actor, id, data),
);

export const deleteVlanAction = authedAction(
  { permission: 'vlan.write', audience: 'staff', input: idInput },
  async ({ actor }, { id }) => {
    await vlanService.remove(actor, id);
    return { id };
  },
);

export const restoreVlanAction = authedAction(
  { permission: 'vlan.write', audience: 'staff', input: idInput },
  ({ actor }, { id }) => vlanService.restore(actor, id),
);
