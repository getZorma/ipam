import { getTranslations } from 'next-intl/server';
import { ForbiddenPage } from '@/components/common/forbidden-page';
import { PageHeader } from '@/components/common/page-header';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { ExportForm } from './export-form';

export async function generateMetadata() {
  const t = await getTranslations('importExport.export');
  return { title: t('title') };
}

export default async function ExportPage() {
  const actor = await requireStaffPage();
  const t = await getTranslations('importExport.export');
  if (!can(actor, 'export.csv')) return <ForbiddenPage title={t('title')} />;
  return (
    <section className="flex max-w-2xl flex-col gap-4">
      <PageHeader title={t('title')} description={t('description')} />
      <ExportForm />
    </section>
  );
}
