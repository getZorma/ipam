'use server';

import { z } from 'zod';
import { createSiteInputSchema, idSchema, updateSiteInputSchema } from '@/server/contracts';
import { authedAction } from '@/server/http';
import { siteService } from '@/server/services/site';

const idInput = z.strictObject({ id: idSchema });

export const createSiteAction = authedAction(
  { permission: 'site.write', audience: 'staff', input: createSiteInputSchema },
  ({ actor }, input) => siteService.create(actor, input),
);

export const updateSiteAction = authedAction(
  {
    permission: 'site.write',
    audience: 'staff',
    input: z.strictObject({ id: idSchema, data: updateSiteInputSchema }),
  },
  ({ actor }, { id, data }) => siteService.update(actor, id, data),
);

export const deleteSiteAction = authedAction(
  { permission: 'site.write', audience: 'staff', input: idInput },
  async ({ actor }, { id }) => {
    await siteService.remove(actor, id);
    return { id };
  },
);

export const restoreSiteAction = authedAction(
  { permission: 'site.write', audience: 'staff', input: idInput },
  ({ actor }, { id }) => siteService.restore(actor, id),
);
