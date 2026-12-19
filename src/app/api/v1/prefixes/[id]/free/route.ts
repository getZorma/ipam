// AP-07 – freie Blöcke eines Containers (Belegungsansicht).
import { idParamsSchema } from '@/server/contracts/common';
import { withApi } from '@/server/http/wrappers';
import { prefixService } from '@/server/services/prefix';

/** Freie Blöcke eines Containers */
export const GET = withApi(
  { permission: 'prefix.next_free', audience: 'staff', params: idParamsSchema },
  ({ actor, params }) => prefixService.freeBlocks(actor, params.id),
);
