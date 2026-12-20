import { z } from 'zod';
import { createVlanInputSchema, vlanListQuerySchema } from '@/server/contracts';
import { created, withApi } from '@/server/http';
import { vlanService } from '@/server/services/vlan';

// `z.coerce.boolean()` würde `?includeDeleted=false` als `true` lesen.
const querySchema = vlanListQuerySchema.extend({ includeDeleted: z.stringbool().optional() });

/** VLANs auflisten */
export const GET = withApi(
  { permission: 'site.read', audience: 'staff', query: querySchema },
  ({ actor, query }) => vlanService.list(actor, query),
);

/** VLAN anlegen */
export const POST = withApi(
  { permission: 'vlan.write', audience: 'staff', body: createVlanInputSchema },
  async ({ actor, body }) => {
    const vlan = await vlanService.create(actor, body);
    return created(vlan, `/api/v1/vlans/${vlan.id}`);
  },
);
