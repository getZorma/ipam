import { createVpnPoolInputSchema } from '@/server/contracts/vpn';
import { created, withApi } from '@/server/http';
import { vpnService } from '@/server/services';

/** Transfernetz-Pools */
export const GET = withApi({ permission: 'vpn.read', audience: 'staff' }, async ({ actor }) =>
  vpnService.listPools(actor),
);

/** Pool anlegen */
export const POST = withApi(
  { permission: 'vpn.write', audience: 'staff', body: createVpnPoolInputSchema },
  async ({ actor, body }) => {
    const pool = await vpnService.createPool(actor, body);
    return created(pool, `/api/v1/vpn/pools/${pool.id}`);
  },
);
