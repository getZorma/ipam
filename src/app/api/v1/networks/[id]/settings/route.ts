// AP-08 – „Netz bearbeiten“: der einzige Schreibweg für Netzeinstellungen und Gateways (A §2.3).
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http/wrappers';
import { resolveVersion } from '@/server/services/address/version';
import { networkService } from '@/server/services/network';
import { editNetworkBodySchema } from '@/server/services/network/schemas';

/** „Netz bearbeiten“: vollständiger Zielzustand + Begründung */
export const PUT = withApi(
  {
    permission: 'network.edit',
    audience: 'staff',
    params: idParamsSchema,
    body: editNetworkBodySchema,
  },
  ({ actor, params, body, ifMatch }) =>
    networkService.editNetwork(actor, params.id, {
      ...body,
      version: resolveVersion(body.version, ifMatch),
    }),
);
