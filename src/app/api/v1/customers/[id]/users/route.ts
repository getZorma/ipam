import {
  createCustomerUserInputSchema,
  idParamsSchema,
  userListQuerySchema,
} from '@/server/contracts';
import { ValidationError } from '@/server/errors';
import { created, withApi } from '@/server/http';
import { userService } from '@/server/services/user';

/** Benutzer eines Kunden */
export const GET = withApi(
  {
    permission: 'customer_user.manage',
    allowToken: false,
    params: idParamsSchema,
    query: userListQuerySchema.omit({ customerId: true, type: true }),
  },
  ({ actor, params, query }) => userService.listCustomerUsers(actor, params.id, query),
);

/** Kundenbenutzer anlegen */
export const POST = withApi(
  {
    permission: 'customer_user.manage',
    allowToken: false,
    params: idParamsSchema,
    body: createCustomerUserInputSchema,
  },
  async ({ actor, params, body }) => {
    // Der Kunde steht im Pfad; ein abweichender Wert im Body ist ein Fehler, kein Umweg.
    if (body.customerId !== undefined && body.customerId !== params.id) {
      throw new ValidationError([
        { path: 'customerId', code: 'custom', message: 'customer_id_mismatch' },
      ]);
    }
    const result = await userService.createCustomerUser(actor, { ...body, customerId: params.id });
    return created(result);
  },
);
