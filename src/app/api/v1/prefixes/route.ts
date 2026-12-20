// AP-07 – Prefixe auflisten und Container anlegen (siehe src/server/contracts/api-routes.ts).
import { createContainerInputSchema } from '@/server/contracts/prefixes';
import { created, withApi } from '@/server/http/wrappers';
import { prefixService } from '@/server/services/prefix';
import { prefixListRouteQuerySchema } from '@/server/services/prefix/schemas';
import { withVpnWarnings } from '@/server/services/vpn/prefix-warnings';

/** Prefixe auflisten/filtern */
export const GET = withApi(
  { permission: 'prefix.read', query: prefixListRouteQuerySchema },
  ({ actor, query }) => prefixService.list(actor, query),
);

/** Container anlegen */
export const POST = withApi(
  { permission: 'prefix.write', audience: 'staff', body: createContainerInputSchema },
  async ({ actor, body }) => {
    const prefix = await prefixService.createContainer(actor, body);
    return created(await withVpnWarnings(actor, prefix, prefix), `/api/v1/prefixes/${prefix.id}`);
  },
);
