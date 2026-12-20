// AP-07 – Prefix aus dem Papierkorb wiederherstellen.
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http/wrappers';
import { prefixService } from '@/server/services/prefix';

/** Prefix wiederherstellen */
export const POST = withApi(
  { permission: 'prefix.write', audience: 'staff', params: idParamsSchema },
  ({ actor, params }) => prefixService.restore(actor, params.id),
);
