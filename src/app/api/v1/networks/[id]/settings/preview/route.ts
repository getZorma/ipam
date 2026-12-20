// AP-08 – Prüfseite von „Netz bearbeiten“: Differenz und Konflikte, ohne zu schreiben.
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http/wrappers';
import { resolveVersion } from '@/server/services/address/version';
import { networkService } from '@/server/services/network';
import { editNetworkBodySchema } from '@/server/services/network/schemas';

/** Differenz und Konflikte ohne Schreiben */
export const POST = withApi(
  {
    permission: 'network.edit',
    audience: 'staff',
    params: idParamsSchema,
    body: editNetworkBodySchema,
  },
  ({ actor, params, body, ifMatch }) =>
    networkService.previewEdit(actor, params.id, {
      ...body,
      version: resolveVersion(body.version, ifMatch),
    }),
);
