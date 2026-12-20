import { createVpnTunnelInputSchema, vpnTunnelListQuerySchema } from '@/server/contracts/vpn';
import { created, withApi } from '@/server/http';
import { vpnService } from '@/server/services';

/** Tunnel auflisten */
export const GET = withApi(
  { permission: 'vpn.read', audience: 'staff', query: vpnTunnelListQuerySchema },
  async ({ actor, query }) => vpnService.listTunnels(actor, query),
);

/** Tunnel anlegen (Transfernetz automatisch) */
export const POST = withApi(
  { permission: 'vpn.write', audience: 'staff', body: createVpnTunnelInputSchema },
  async ({ actor, body }) => {
    const tunnel = await vpnService.createTunnel(actor, body);
    return created(tunnel, `/api/v1/vpn/tunnels/${tunnel.id}`);
  },
);
