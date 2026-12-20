import { getTranslations } from 'next-intl/server';
import { ForbiddenPage } from '@/components/common/forbidden-page';
import { PageHeader } from '@/components/common/page-header';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { ImportForm } from './import-form';

export async function generateMetadata() {
  const t = await getTranslations('importExport.import');
  return { title: t('title') };
}

export default async function ImportPage() {
  const actor = await requireStaffPage();
  const types = [
    ...(can(actor, 'import.addresses') ? (['addresses'] as const) : []),
    ...(can(actor, 'import.prefixes') ? (['prefixes'] as const) : []),
  ];
  const t = await getTranslations('importExport.import');
  if (types.length === 0) return <ForbiddenPage title={t('title')} />;
  return (
    <section className="flex max-w-4xl flex-col gap-4">
      <PageHeader title={t('title')} description={t('description')} />
      <ImportForm types={types} />
    </section>
  );
}
