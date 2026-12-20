import { RATE_LIMITS } from '@/server/contracts/auth';
import { UPDATE_REAUTH_MINUTES, rollbackInputSchema } from '@/server/contracts/system';
import { withApi } from '@/server/http';
import { updateService } from '@/server/services/update';

/** Auf Vorversion zurück (Eintippen der Vorversion, Re-Auth ≤ 5 min) */
export const POST = withApi(
  {
    permission: 'system.update',
    audience: 'staff',
    allowToken: false,
    body: rollbackInputSchema,
    recentAuthMinutes: UPDATE_REAUTH_MINUTES,
    rateLimit: RATE_LIMITS.backupCreate,
  },
  async ({ actor, body }) =>
    Response.json(await updateService.rollback(actor, body), {
      status: 202,
      headers: { 'cache-control': 'no-store' },
    }),
);
