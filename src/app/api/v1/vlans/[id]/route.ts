import { idParamsSchema, updateVlanInputSchema } from '@/server/contracts';
import { withApi } from '@/server/http';
import { vlanService } from '@/server/services/vlan';

/** VLAN lesen */
export const GET = withApi(
  { permission: 'site.read', audience: 'staff', params: idParamsSchema },
  ({ actor, params }) => vlanService.get(actor, params.id),
);

/** VLAN ändern */
export const PATCH = withApi(
  {
    permission: 'vlan.write',
    audience: 'staff',
    params: idParamsSchema,
    body: updateVlanInputSchema,
  },
  ({ actor, params, body }) => vlanService.update(actor, params.id, body),
);

/** VLAN löschen (Soft-Delete) */
export const DELETE = withApi(
  { permission: 'vlan.write', audience: 'staff', params: idParamsSchema },
  ({ actor, params }) => vlanService.remove(actor, params.id),
);
