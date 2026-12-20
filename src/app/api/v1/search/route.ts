import { searchQuerySchema } from '@/server/contracts/search';
import { withApi } from '@/server/http';
import { searchService } from '@/server/services';

/** Globale Suche */
export const GET = withApi(
  { permission: 'prefix.read', query: searchQuerySchema },
  async ({ actor, query }) => searchService.search(actor, query),
);
