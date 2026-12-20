import { z } from 'zod';
import { networkAddressQuerySchema } from '@/server/contracts/addresses';
import { idParamsSchema } from '@/server/contracts/common';
import { created, withApi } from '@/server/http/wrappers';
import { addressService, routeSchemasFor } from '@/server/services/address';

const querySchema = networkAddressQuerySchema.extend({
  /** `table`: Ansicht „Adressen pflegen“ mit freien Abschnitten und DHCP-Bändern. */
  view: z.enum(['list', 'table']).default('list'),
});

/** Adressen eines Netzes (?view=table für freie Abschnitte) */
export const GET = withApi(
  { permission: 'address.read', params: idParamsSchema, query: querySchema },
  async ({ actor, params, query: { view, ...query } }) =>
    view === 'table'
      ? addressService.networkView(actor, params.id, query)
      : addressService.listInNetwork(actor, params.id, query),
);

/** Adresse anlegen */
export const POST = withApi(
  {
    permission: 'address.write',
    params: idParamsSchema,
    body: (actor) => routeSchemasFor(actor.type).create,
  },
  async ({ actor, params, body }) => {
    const address = await addressService.create(actor, params.id, body);
    return created(address, `/api/v1/addresses/${address.id}`);
  },
);
