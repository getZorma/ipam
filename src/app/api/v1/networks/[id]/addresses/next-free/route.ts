import { nextFreeAddressQuerySchema } from '@/server/contracts/addresses';
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http';
import { addressService } from '@/server/services/address';

/** Nächste freie IP (Vorschau) */
export const GET = withApi(
  { permission: 'address.allocate', params: idParamsSchema, query: nextFreeAddressQuerySchema },
  async ({ actor, params, query }) => ({
    addresses: await addressService.nextFree(actor, params.id, query),
  }),
);
