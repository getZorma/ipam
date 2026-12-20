import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { requireStaffPage } from '@/server/authz/actor';
import { requirePermission } from '@/server/authz/can';
import { systemSettingsService } from '@/server/services/system-settings';
import { SettingsView } from './settings-view';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  const t = await getTranslations('system.settings');
  return { title: t('title') };
}

export default async function SettingsPage() {
  const actor = await requireStaffPage();
  requirePermission(actor, 'system.settings');
  const t = await getTranslations('system.settings');
  const settings = await systemSettingsService.get(actor);
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <SettingsView settings={settings} />
    </>
  );
}
