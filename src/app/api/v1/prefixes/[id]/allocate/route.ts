// AP-07 – Netz aus einem Container zuteilen (Suche unter Adressraum-Sperre).
import { idParamsSchema } from '@/server/contracts/common';
import { created, withApi } from '@/server/http/wrappers';
import { prefixService } from '@/server/services/prefix';
import { allocateNetworkInputSchema } from '@/server/services/prefix/schemas';
import { withVpnWarnings } from '@/server/services/vpn/prefix-warnings';

/** Netz aus Container zuteilen */
export const POST = withApi(
  {
    permission: 'prefix.allocate',
    audience: 'staff',
    params: idParamsSchema,
    body: allocateNetworkInputSchema,
  },
  async ({ actor, params, body }) => {
    const network = await prefixService.allocate(actor, params.id, body);
    return created(
      await withVpnWarnings(actor, network, network.prefix),
      `/api/v1/networks/${network.prefix.id}`,
    );
  },
);
