// AP-07 – direkte Kinder eines Prefix.
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http/wrappers';
import { prefixService } from '@/server/services/prefix';
import { childrenQuerySchema } from '@/server/services/prefix/schemas';

/** Direkte Kinder */
export const GET = withApi(
  { permission: 'prefix.read', params: idParamsSchema, query: childrenQuerySchema },
  ({ actor, params, query }) => prefixService.children(actor, params.id, query),
);
