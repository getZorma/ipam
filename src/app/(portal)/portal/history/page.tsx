import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { NetworkHistory } from '@/components/ipam/network';
import { requirePortalPage } from '@/server/authz/actor';
import { withMockFallback } from '@/server/mocks/fallback';
import { auditService } from '@/server/services/audit';
import { mockCustomerHistory } from '../_mocks';

export async function generateMetadata() {
  const t = await getTranslations('portal.history');
  return { title: t('title') };
}

/**
 * Verlauf: letzte Änderungen an den eigenen Objekten. Interne Akteure erscheinen als „Betreiber“,
 * interne Felder fehlen im Diff – das stellt der Audit-Service für Kundenakteure sicher.
 */
export default async function Page() {
  const t = await getTranslations('portal.history');
  const actor = await requirePortalPage();
  const entries = await withMockFallback(
    () => auditService.recent(actor, 100),
    () => mockCustomerHistory,
  );
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('title')} description={t('description')} />
      <NetworkHistory entries={entries} />
    </div>
  );
}
