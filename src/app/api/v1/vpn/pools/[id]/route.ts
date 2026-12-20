import { idParamsSchema } from '@/server/contracts/common';
import { updateVpnPoolInputSchema } from '@/server/contracts/vpn';
import { withApi } from '@/server/http';
import { vpnService } from '@/server/services';

/** Pool ändern */
export const PATCH = withApi(
  {
    permission: 'vpn.write',
    audience: 'staff',
    params: idParamsSchema,
    body: updateVpnPoolInputSchema,
  },
  async ({ actor, params, body }) => vpnService.updatePool(actor, params.id, body),
);

/** Pool löschen */
export const DELETE = withApi(
  { permission: 'vpn.write', audience: 'staff', params: idParamsSchema },
  async ({ actor, params }) => {
    await vpnService.deletePool(actor, params.id);
  },
);
