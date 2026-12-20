import { idParamsSchema, updateSiteInputSchema } from '@/server/contracts';
import { withApi } from '@/server/http';
import { siteService } from '@/server/services/site';

/** Standort lesen */
export const GET = withApi(
  { permission: 'site.read', audience: 'staff', params: idParamsSchema },
  ({ actor, params }) => siteService.get(actor, params.id),
);

/** Standort ändern */
export const PATCH = withApi(
  {
    permission: 'site.write',
    audience: 'staff',
    params: idParamsSchema,
    body: updateSiteInputSchema,
  },
  ({ actor, params, body }) => siteService.update(actor, params.id, body),
);

/** Standort löschen (Soft-Delete) */
export const DELETE = withApi(
  { permission: 'site.write', audience: 'staff', params: idParamsSchema },
  ({ actor, params }) => siteService.remove(actor, params.id),
);
