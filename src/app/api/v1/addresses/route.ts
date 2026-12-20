import { addressListQuerySchema } from '@/server/contracts/addresses';
import { withApi } from '@/server/http';
import { addressService } from '@/server/services/address';

/** Adressen netzübergreifend suchen */
export const GET = withApi(
  { permission: 'address.read', query: addressListQuerySchema },
  async ({ actor, query }) => addressService.list(actor, query),
);
