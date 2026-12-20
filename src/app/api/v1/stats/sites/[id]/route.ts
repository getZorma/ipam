import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http';
import { statsService } from '@/server/services';

/** Auslastung eines Standorts */
export const GET = withApi(
  { permission: 'site.read', audience: 'staff', params: idParamsSchema },
  async ({ actor, params }) => statsService.site(actor, params.id),
);
