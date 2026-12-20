// AP-07 – Prefix lesen, Container-Metadaten ändern, Prefix löschen.
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http/wrappers';
import { resolveVersion } from '@/server/services/address/version';
import { prefixService } from '@/server/services/prefix';
import { containerPatchBodySchema, deletePrefixBodySchema } from '@/server/services/prefix/schemas';

/** Prefix lesen */
export const GET = withApi(
  { permission: 'prefix.read', params: idParamsSchema },
  ({ actor, params }) => prefixService.get(actor, params.id),
);

/** Container-Metadaten ändern (Netze: ausschließlich „Netz bearbeiten“) */
export const PATCH = withApi(
  {
    permission: 'prefix.write',
    audience: 'staff',
    params: idParamsSchema,
    body: containerPatchBodySchema,
  },
  ({ actor, params, body, ifMatch }) =>
    prefixService.updateContainer(actor, params.id, {
      ...body,
      version: resolveVersion(body.version, ifMatch),
    }),
);

/** Prefix löschen (Papierkorb) */
export const DELETE = withApi(
  {
    permission: 'prefix.write',
    audience: 'staff',
    params: idParamsSchema,
    body: deletePrefixBodySchema,
  },
  async ({ actor, params, body, ifMatch }) => {
    await prefixService.remove(actor, params.id, {
      version: resolveVersion(body.version, ifMatch),
    });
  },
);
