// AP-07 – Prefix aufteilen (mit `dryRun` als Vorschau).
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http/wrappers';
import { resolveVersion } from '@/server/services/address/version';
import { prefixService } from '@/server/services/prefix';
import { splitPrefixBodySchema } from '@/server/services/prefix/schemas';

/** Prefix aufteilen */
export const POST = withApi(
  {
    permission: 'prefix.write',
    audience: 'staff',
    params: idParamsSchema,
    body: splitPrefixBodySchema,
  },
  ({ actor, params, body, ifMatch }) =>
    prefixService.split(actor, params.id, {
      ...body,
      version: resolveVersion(body.version, ifMatch),
    }),
);
