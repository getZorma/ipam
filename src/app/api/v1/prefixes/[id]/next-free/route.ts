// AP-07 – nächstes freies Netz (Vorschau ohne Sperre).
import { idParamsSchema } from '@/server/contracts/common';
import { nextFreeQuerySchema } from '@/server/contracts/prefixes';
import { withApi } from '@/server/http/wrappers';
import { prefixService } from '@/server/services/prefix';

/** Nächstes freies Netz (Vorschau) */
export const GET = withApi(
  {
    permission: 'prefix.next_free',
    audience: 'staff',
    params: idParamsSchema,
    query: nextFreeQuerySchema,
  },
  ({ actor, params, query }) => prefixService.nextFree(actor, params.id, query),
);
