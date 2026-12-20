import { getTranslations } from 'next-intl/server';
import { ForbiddenPage } from '@/components/common/forbidden-page';
import { PageHeader } from '@/components/common/page-header';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { systemSettingsService } from '@/server/services/system-settings';
import { SettingsView } from './settings-view';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  const t = await getTranslations('system.settings');
  return { title: t('title') };
}

export default async function SettingsPage() {
  const actor = await requireStaffPage();
  const t = await getTranslations('system.settings');
  if (!can(actor, 'system.settings')) return <ForbiddenPage title={t('title')} />;
  const settings = await systemSettingsService.get(actor);
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <SettingsView settings={settings} />
    </>
  );
}
