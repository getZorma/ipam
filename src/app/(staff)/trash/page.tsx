import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState } from '@/components/common/states';
import { TrashTable } from '@/components/ipam/prefix/trash-table';
import { requireStaffPage } from '@/server/authz/actor';
import type { PrefixStaffDto } from '@/server/contracts/prefixes';
import { can } from '@/server/authz/can';
import { ForbiddenError } from '@/server/errors';
import { prefixService } from '@/server/services';
import { restoreAction } from '../prefixes/actions';
import { forbiddenProblem } from '../prefixes/_lib/data';

export async function generateMetadata() {
  const t = await getTranslations('prefixes.trash');
  return { title: t('title') };
}

/** Papierkorb für gelöschte Prefixe; Wiederherstellen prüft die Überschneidung neu. */
export default async function TrashPage() {
  const [actor, t] = await Promise.all([requireStaffPage(), getTranslations('prefixes.trash')]);
  let items: PrefixStaffDto[] | null = null;
  try {
    items = (await prefixService.listTrash(actor, { limit: 200 })).items;
  } catch (error) {
    if (!(error instanceof ForbiddenError)) throw error;
  }

  if (!items) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title={t('title')} />
        <ErrorState error={forbiddenProblem} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('title')} description={t('description')} />
      <TrashTable rows={items} restore={restoreAction} canRestore={can(actor, 'prefix.write')} />
    </div>
  );
}
