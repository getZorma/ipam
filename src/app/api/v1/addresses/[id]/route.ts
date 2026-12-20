import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http';
import { addressService, resolveVersion, routeSchemasFor } from '@/server/services/address';

/** Adresse lesen */
export const GET = withApi(
  { permission: 'address.read', params: idParamsSchema },
  async ({ actor, params }) => addressService.get(actor, params.id),
);

/** Adresse ändern */
export const PATCH = withApi(
  {
    permission: ['address.write', 'address.edit_assigned'],
    params: idParamsSchema,
    body: (actor) => routeSchemasFor(actor.type).update,
  },
  async ({ actor, params, body, ifMatch }) =>
    addressService.update(actor, params.id, {
      ...body,
      version: resolveVersion(body.version, ifMatch),
    }),
);

/** Adresse freigeben */
export const DELETE = withApi(
  {
    permission: 'address.write',
    params: idParamsSchema,
    body: (actor) => routeSchemasFor(actor.type).release,
  },
  async ({ actor, params, body, ifMatch }) => {
    await addressService.release(actor, params.id, {
      version: resolveVersion(body.version, ifMatch),
    });
  },
);
