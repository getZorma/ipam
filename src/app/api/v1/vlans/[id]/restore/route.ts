import { idParamsSchema } from '@/server/contracts';
import { withApi } from '@/server/http';
import { vlanService } from '@/server/services/vlan';

/** VLAN wiederherstellen */
export const POST = withApi(
  { permission: 'vlan.write', audience: 'staff', params: idParamsSchema },
  ({ actor, params }) => vlanService.restore(actor, params.id),
);
