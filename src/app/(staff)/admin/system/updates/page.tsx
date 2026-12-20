import { getTranslations } from 'next-intl/server';
import { ForbiddenPage } from '@/components/common/forbidden-page';
import { PageHeader } from '@/components/common/page-header';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { updateService } from '@/server/services/update';
import { UpdatesView } from './updates-view';

/** Updates und Backups – nur Superadmin (`system.update`). Datenseite: nie gecacht. */
export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  const t = await getTranslations('system.updates');
  return { title: t('title') };
}

export default async function UpdatesPage() {
  const actor = await requireStaffPage();
  const t = await getTranslations('system.updates');
  if (!can(actor, 'system.update')) return <ForbiddenPage title={t('title')} />;

  const overview = await updateService.overview(actor);
  // Ein nicht erreichbarer Updater darf die Seite nicht verhindern: Listen bleiben dann leer.
  const [jobs, backups] = overview.updaterReachable
    ? await Promise.all([
        updateService.listJobs(actor).catch(() => []),
        updateService.listBackups(actor).catch(() => []),
      ])
    : [[], []];
  const running = jobs.find((job) => job.status === 'running');

  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <UpdatesView
        overview={overview}
        jobs={jobs}
        backups={backups}
        runningJobId={running?.id ?? null}
      />
    </>
  );
}
