import { withApi } from '@/server/http';
import { addressService, routeSchemasFor } from '@/server/services/address';

/** Bulk-Pflege (alles oder nichts) */
export const POST = withApi(
  {
    permission: 'address.write',
    body: (actor) => routeSchemasFor(actor.type).bulk,
  },
  async ({ actor, body }) => addressService.bulk(actor, body),
);
