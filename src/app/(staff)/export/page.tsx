import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { ForbiddenError } from '@/server/errors';
import { ExportForm } from './export-form';

export async function generateMetadata() {
  const t = await getTranslations('importExport.export');
  return { title: t('title') };
}

export default async function ExportPage() {
  const actor = await requireStaffPage();
  if (!can(actor, 'export.csv')) throw new ForbiddenError();
  const t = await getTranslations('importExport.export');
  return (
    <section className="flex max-w-2xl flex-col gap-4">
      <PageHeader title={t('title')} description={t('description')} />
      <ExportForm />
    </section>
  );
}
