import { idParamsSchema, updateUserInputSchema } from '@/server/contracts';
import { withApi } from '@/server/http';
import { userService } from '@/server/services/user';

const permission = ['user.manage', 'customer_user.manage'] as const;
const common = {
  permission,
  audience: 'staff',
  allowToken: false,
  params: idParamsSchema,
} as const;

/** Benutzer lesen */
export const GET = withApi(common, ({ actor, params }) => userService.get(actor, params.id));

/** Benutzer ändern */
export const PATCH = withApi(
  { ...common, body: updateUserInputSchema },
  ({ actor, params, body }) => userService.update(actor, params.id, body),
);

/** Benutzer löschen */
export const DELETE = withApi(common, ({ actor, params }) => userService.remove(actor, params.id));
