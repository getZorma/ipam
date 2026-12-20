import { idParamsSchema } from '@/server/contracts';
import { withApi } from '@/server/http';
import { siteService } from '@/server/services/site';

/** Standort wiederherstellen */
export const POST = withApi(
  { permission: 'site.write', audience: 'staff', params: idParamsSchema },
  ({ actor, params }) => siteService.restore(actor, params.id),
);
