import { z } from 'zod';
import { idParamsSchema, versionSchema } from '@/server/contracts/common';
import { updateVpnTunnelInputSchema } from '@/server/contracts/vpn';
import { requireVersion, withApi } from '@/server/http';
import { vpnService } from '@/server/services';

/** Tunnel lesen */
export const GET = withApi(
  { permission: 'vpn.read', audience: 'staff', params: idParamsSchema },
  async ({ actor, params }) => vpnService.getTunnel(actor, params.id),
);

/** Tunnel ändern */
export const PUT = withApi(
  {
    permission: 'vpn.write',
    audience: 'staff',
    params: idParamsSchema,
    body: updateVpnTunnelInputSchema,
  },
  async ({ actor, params, body, ifMatch }) =>
    vpnService.updateTunnel(actor, params.id, {
      ...body,
      version: requireVersion(body.version, ifMatch),
    }),
);

const deleteBodySchema = z.strictObject({ version: versionSchema.optional() });

/** Tunnel löschen */
export const DELETE = withApi(
  { permission: 'vpn.write', audience: 'staff', params: idParamsSchema, body: deleteBodySchema },
  async ({ actor, params, body, ifMatch }) => {
    await vpnService.deleteTunnel(actor, params.id, {
      version: requireVersion(body.version, ifMatch),
    });
  },
);
