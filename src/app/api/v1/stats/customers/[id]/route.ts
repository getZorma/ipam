import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http';
import { statsService } from '@/server/services';

/** Auslastung eines Kunden */
export const GET = withApi(
  { permission: 'customer.read', params: idParamsSchema },
  async ({ actor, params }) => statsService.customer(actor, params.id),
);
