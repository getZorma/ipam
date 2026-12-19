import { z } from 'zod';
import { createSiteInputSchema, siteListQuerySchema } from '@/server/contracts';
import { created, withApi } from '@/server/http';
import { siteService } from '@/server/services/site';

// `z.coerce.boolean()` würde `?includeDeleted=false` als `true` lesen.
const querySchema = siteListQuerySchema.extend({ includeDeleted: z.stringbool().optional() });

/** Standorte auflisten */
export const GET = withApi(
  { permission: 'site.read', audience: 'staff', query: querySchema },
  ({ actor, query }) => siteService.list(actor, query),
);

/** Standort anlegen */
export const POST = withApi(
  { permission: 'site.write', audience: 'staff', body: createSiteInputSchema },
  async ({ actor, body }) => {
    const site = await siteService.create(actor, body);
    return created(site, `/api/v1/sites/${site.id}`);
  },
);
