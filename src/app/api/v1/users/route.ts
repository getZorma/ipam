import { createUserInputSchema, userListQuerySchema } from '@/server/contracts';
import { created, withApi } from '@/server/http';
import { userService } from '@/server/services/user';

const permission = ['user.manage', 'customer_user.manage'] as const;

/** Benutzer auflisten */
export const GET = withApi(
  { permission, audience: 'staff', allowToken: false, query: userListQuerySchema },
  ({ actor, query }) => userService.list(actor, query),
);

/** Benutzer anlegen/einladen */
export const POST = withApi(
  { permission, audience: 'staff', allowToken: false, body: createUserInputSchema },
  async ({ actor, body }) => {
    const result = await userService.create(actor, body);
    return created(result, `/api/v1/users/${result.user.id}`);
  },
);
