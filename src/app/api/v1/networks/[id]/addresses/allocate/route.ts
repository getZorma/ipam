import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http';
import { addressService, routeSchemasFor } from '@/server/services/address';

/** Nächste freie IP belegen */
export const POST = withApi(
  {
    permission: 'address.allocate',
    params: idParamsSchema,
    body: (actor) => routeSchemasFor(actor.type).allocate,
  },
  async ({ actor, params, body }) => ({
    items: await addressService.allocate(actor, params.id, body),
  }),
);
