import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { NetworkEditForm, valuesFromNetwork } from '@/components/ipam/network';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { requireStaffPage } from '@/server/authz/actor';
import type { SiteRef, VlanRef } from '@/server/contracts/sites';
import { mockNetwork, mockSites } from '@/server/mocks/fixtures';
import { withMockFallback } from '@/server/mocks/fallback';
import { networkService } from '@/server/services/network';
import { siteService } from '@/server/services/site';
import { vlanService } from '@/server/services/vlan';
import { orNotFound, parseIdParam } from '../../_lib/load';
import { editNetworkAction, previewEditNetworkAction } from './actions';

export async function generateMetadata() {
  const t = await getTranslations('networks.page');
  return { title: t('editTitle') };
}

/** „Netz bearbeiten“ – eigene Seite, eigene Server Action (A §2.3, §4.2). */
export default async function Page(props: PageProps<'/networks/[id]/edit'>) {
  const t = await getTranslations('networks.page');
  const actor = await requireStaffPage();
  const id = await parseIdParam(props.params);

  const network = await orNotFound(() =>
    withMockFallback(
      () => networkService.get(actor, id),
      () => mockNetwork,
    ),
  );
  const { prefix, capabilities } = network;

  if (!capabilities.canEditNetwork) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">{t('editTitle')}</h1>
        <Alert variant="destructive">
          <AlertTitle>{t('forbiddenTitle')}</AlertTitle>
          <AlertDescription>
            {t('forbiddenText')}{' '}
            <Link href={`/networks/${id}`} className="underline">
              {t('backToAddresses')}
            </Link>
          </AlertDescription>
        </Alert>
      </div>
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
            () => (network.vlan ? [network.vlan] : []),
          ),
        ] as const,
    ),
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={
          <>
            {t('editTitle')} <span className="ip-text text-lg font-normal">{prefix.cidr}</span>
          </>
        }
        breadcrumbs={[
          { label: t('prefixes'), href: '/prefixes' },
          { label: <span className="ip-text">{prefix.cidr}</span>, href: `/networks/${id}` },
          { label: t('editTitle') },
        ]}
        breadcrumbLabel={t('breadcrumb')}
      />

      <NetworkEditForm
        mode="edit"
        initial={valuesFromNetwork(network)}
        networkId={id}
        version={prefix.version}
        sites={sites}
        vlansBySite={Object.fromEntries(vlanEntries)}
        canEditGateways={capabilities.canEditGateways}
        cancelHref={`/networks/${id}`}
        onPreview={previewEditNetworkAction}
        onEdit={editNetworkAction}
      />
    </div>
  );
}
