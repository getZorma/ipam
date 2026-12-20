// AP-07 – Auslastung eines Prefix.
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http/wrappers';
import { prefixService } from '@/server/services/prefix';

/** Auslastung */
export const GET = withApi(
  { permission: 'prefix.read', params: idParamsSchema },
  ({ actor, params }) => prefixService.usage(actor, params.id),
);
