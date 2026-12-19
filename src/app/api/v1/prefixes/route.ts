// AP-07 – Prefixe auflisten und Container anlegen (siehe src/server/contracts/api-routes.ts).
import { createContainerInputSchema, prefixListQuerySchema } from '@/server/contracts/prefixes';
import { created, withApi } from '@/server/http/wrappers';
import { prefixService } from '@/server/services/prefix';

/** Prefixe auflisten/filtern */
export const GET = withApi(
  { permission: 'prefix.read', query: prefixListQuerySchema },
  ({ actor, query }) => prefixService.list(actor, query),
);

/** Container anlegen */
export const POST = withApi(
  { permission: 'prefix.write', audience: 'staff', body: createContainerInputSchema },
  async ({ actor, body }) => {
    const prefix = await prefixService.createContainer(actor, body);
    return created(prefix, `/api/v1/prefixes/${prefix.id}`);
  },
);
