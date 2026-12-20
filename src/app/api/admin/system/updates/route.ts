import { startUpdateInputSchema } from '@/server/contracts/system';
import { UPDATE_REAUTH_MINUTES } from '@/server/contracts/system';
import { withApi } from '@/server/http';
import { updateService } from '@/server/services/update';

const OPTIONS = { permission: 'system.update', audience: 'staff', allowToken: false } as const;

/** Verfügbare Versionen, Job-Historie */
export const GET = withApi(OPTIONS, async ({ actor }) => {
  const [overview, jobs] = await Promise.all([updateService.overview(actor), overviewJobs(actor)]);
  return { overview, jobs };
});

async function overviewJobs(actor: Parameters<typeof updateService.listJobs>[0]) {
  // Ein nicht erreichbarer Updater darf die Übersicht nicht verhindern.
  return updateService.listJobs(actor).catch(() => []);
}

/** Update starten (Re-Auth ≤ 5 min) */
export const POST = withApi(
  { ...OPTIONS, body: startUpdateInputSchema, recentAuthMinutes: UPDATE_REAUTH_MINUTES },
  async ({ actor, body }) =>
    Response.json(await updateService.start(actor, body), {
      status: 202,
      headers: { 'cache-control': 'no-store' },
    }),
);
