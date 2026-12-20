import { idParamsSchema, setUserRolesInputSchema } from '@/server/contracts';
import { withApi } from '@/server/http';
import { userService } from '@/server/services/user';

/** Rollen setzen (ersetzt alle manuell vergebenen Rollen) */
export const PUT = withApi(
  {
    permission: ['user.manage', 'customer_user.manage'],
    audience: 'staff',
    allowToken: false,
    params: idParamsSchema,
    body: setUserRolesInputSchema,
  },
  ({ actor, params, body }) => userService.setRoles(actor, params.id, body),
);
