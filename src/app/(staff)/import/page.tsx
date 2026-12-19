import { getTranslations } from 'next-intl/server';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { ForbiddenError } from '@/server/errors';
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
  if (types.length === 0) throw new ForbiddenError();
  const t = await getTranslations('importExport.import');
  return (
    <section className="flex max-w-4xl flex-col gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
      <p className="text-sm text-muted-foreground">{t('description')}</p>
      <ImportForm types={types} />
    </section>
  );
}
