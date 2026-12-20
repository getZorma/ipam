import { RATE_LIMITS } from '@/server/contracts/auth';
import { UPDATE_REAUTH_MINUTES } from '@/server/contracts/system';
import { withApi } from '@/server/http';
import { updateService } from '@/server/services/update';

const OPTIONS = { permission: 'system.update', audience: 'staff', allowToken: false } as const;

/** Backup-Liste (Metadaten) */
export const GET = withApi(OPTIONS, ({ actor }) => updateService.listBackups(actor));

/** Backup starten (Re-Auth ≤ 5 min, höchstens 3 je Stunde) */
export const POST = withApi(
  { ...OPTIONS, recentAuthMinutes: UPDATE_REAUTH_MINUTES, rateLimit: RATE_LIMITS.backupCreate },
  async ({ actor }) =>
    Response.json(await updateService.startBackup(actor), {
      status: 202,
      headers: { 'cache-control': 'no-store' },
    }),
);
