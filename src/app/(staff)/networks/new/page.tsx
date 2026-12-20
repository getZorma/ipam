import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { NetworkEditForm, emptyNetworkValues } from '@/components/ipam/network';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import type { SiteRef, VlanRef } from '@/server/contracts/sites';
import { mockSites } from '@/server/mocks/fixtures';
import { withMockFallback } from '@/server/mocks/fallback';
import { idSchema } from '@/server/contracts/common';
import { prefixService } from '@/server/services/prefix';
import { siteService } from '@/server/services/site';
import { vlanService } from '@/server/services/vlan';
import { createNetworkAction } from './actions';

export async function generateMetadata() {
  const t = await getTranslations('networks.page');
  return { title: t('newTitle') };
}

/** „Netz anlegen“ – gleiches Formular wie „Netz bearbeiten“. Vorbelegung über `?cidr=&siteId=&parent=`. */
export default async function Page(props: PageProps<'/networks/new'>) {
  const t = await getTranslations('networks.page');
  const actor = await requireStaffPage();
  const query = await props.searchParams;
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

  if (!can(actor, 'prefix.write')) {
    return (
      <Alert variant="destructive">
        <AlertTitle>{t('forbiddenTitle')}</AlertTitle>
        <AlertDescription>
          {t('forbiddenNewText')}{' '}
          <Link href="/prefixes" className="underline">
            {t('prefixes')}
          </Link>
        </AlertDescription>
      </Alert>
    );
  }

  const sites: readonly SiteRef[] = await withMockFallback(
    () => siteService.listAll(actor),
    () => mockSites.map(({ id, code, name }) => ({ id, code, name })),
  );
  const vlanEntries = await Promise.all(
    sites.map(
      async (site) =>
        [
          site.id,
          await withMockFallback<VlanRef[]>(
            () => vlanService.listForSite(actor, site.id),
            () => [],
          ),
        ] as const,
    ),
  );
  // `?parent=<id>` (Link aus der Container-Seite): Standort vom Container übernehmen.
  const parentId = idSchema.safeParse(first(query.parent));
  const parent = parentId.success
    ? await prefixService.get(actor, parentId.data).catch(() => null)
    : null;
  const siteId = parent?.site ? String(parent.site.id) : first(query.siteId);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('newTitle')} className="mb-0" />
      <NetworkEditForm
        mode="create"
        initial={emptyNetworkValues({
          cidr: first(query.cidr) ?? '',
          siteId: sites.some((site) => String(site.id) === siteId) ? siteId : '',
        })}
        sites={sites}
        vlansBySite={Object.fromEntries(vlanEntries)}
        canEditGateways={can(actor, 'network.gateways')}
        cancelHref="/prefixes"
        onCreate={createNetworkAction}
      />
    </div>
  );
}
