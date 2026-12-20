import { idParamsSchema } from '@/server/contracts';
import { withApi } from '@/server/http';
import { customerPatchSchema, customerService } from '@/server/services/customer';

/** Kunde lesen */
export const GET = withApi(
  { permission: 'customer.read', params: idParamsSchema },
  ({ actor, params }) => customerService.get(actor, params.id),
);

/** Kunde ändern */
export const PATCH = withApi(
  {
    permission: 'customer.write',
    audience: 'staff',
    params: idParamsSchema,
    body: customerPatchSchema,
  },
  ({ actor, params, body }) => customerService.update(actor, params.id, body),
);

/** Kunde löschen (Soft-Delete) */
export const DELETE = withApi(
  { permission: 'customer.delete', audience: 'staff', params: idParamsSchema },
  ({ actor, params }) => customerService.remove(actor, params.id),
);
