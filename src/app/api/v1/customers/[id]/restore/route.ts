import { idParamsSchema } from '@/server/contracts';
import { withApi } from '@/server/http';
import { customerService } from '@/server/services/customer';

/** Kunde wiederherstellen */
export const POST = withApi(
  { permission: 'customer.delete', audience: 'staff', params: idParamsSchema },
  ({ actor, params }) => customerService.restore(actor, params.id),
);
