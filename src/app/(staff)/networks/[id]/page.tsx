import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { AddressTable } from '@/components/ipam/address';
import { HistoryList } from '@/components/ipam/history';
import { NetworkSettingsCard } from '@/components/ipam/network';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { requireStaffPage } from '@/server/authz/actor';
import { ADDRESS_STATUSES } from '@/server/contracts/enums';
import { networkAddressQuerySchema } from '@/server/contracts/addresses';
import { mockAddressView, mockNetwork } from '@/server/mocks/fixtures';
import { withMockFallback } from '@/server/mocks/fallback';
import { addressService } from '@/server/services/address';
import { auditService } from '@/server/services/audit';
import { networkService } from '@/server/services/network';
import { orNotFound, parseIdParam } from '../_lib/load';
import {
  allocateAddressAction,
  bulkAddressAction,
  createAddressAction,
  nextFreeAddressAction,
  releaseAddressAction,
  updateAddressAction,
} from './actions';

export async function generateMetadata() {
  const t = await getTranslations('networks.page');
  return { title: t('maintainTitle') };
}

/** „Adressen pflegen“ – Tagesgeschäft. Netzeinstellungen sind hier nur lesbar. */
export default async function Page(props: PageProps<'/networks/[id]'>) {
  const t = await getTranslations('networks.page');
  const actor = await requireStaffPage();
  const id = await parseIdParam(props.params);
  const rawQuery = await props.searchParams;
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const status = first(rawQuery.status);
  const query = networkAddressQuerySchema.parse({
    cursor: first(rawQuery.cursor),
    q: first(rawQuery.q) || undefined,
    status: (ADDRESS_STATUSES as readonly string[]).includes(status ?? '') ? status : undefined,
    limit: 500,
  });

  const network = await orNotFound(() =>
    withMockFallback(
      () => networkService.get(actor, id),
      () => mockNetwork,
    ),
  );
  const [view, history] = await Promise.all([
    orNotFound(() =>
      withMockFallback(
        () => addressService.networkView(actor, id, query),
        () => mockAddressView,
      ),
    ),
    withMockFallback(
      () =>
        auditService.history(actor, 'network', id, {
          limit: 20,
          cursor: first(rawQuery.historyCursor),
        }),
      () => ({ items: [], nextCursor: null }),
    ),
  ]);

  const { prefix, capabilities } = network;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('maintainTitle')}
        breadcrumbs={[
          { label: t('prefixes'), href: '/prefixes' },
          { label: <span className="ip-text">{prefix.cidr}</span> },
        ]}
        breadcrumbLabel={t('breadcrumb')}
        meta={
          <>
            <span className="ip-text text-lg">{prefix.cidr}</span>
            {prefix.name ? <span className="text-muted-foreground">{prefix.name}</span> : null}
            {prefix.customer ? <Badge variant="secondary">{prefix.customer.label}</Badge> : null}
          </>
        }
        actions={
          capabilities.canEditNetwork ? (
            <Button asChild size="sm" variant="outline">
              <Link href={`/networks/${id}/edit`}>{t('editNetwork')}</Link>
            </Button>
          ) : undefined
        }
      />

      <NetworkSettingsCard
        network={network}
        editHref={capabilities.canEditNetwork ? `/networks/${id}/edit` : undefined}
      />

      <section aria-labelledby="addresses-title" className="flex flex-col gap-3">
        <h2 id="addresses-title" className="text-lg font-medium">
          {t('addresses')}
        </h2>
        <AddressTable
          networkId={id}
          networkCidr={prefix.cidr}
          view={view}
          capabilities={capabilities}
          userType="staff"
          editNetworkHref={capabilities.canEditNetwork ? `/networks/${id}/edit` : undefined}
          callbacks={{
            update: updateAddressAction,
            release: releaseAddressAction,
            bulk: bulkAddressAction,
            create: createAddressAction,
            allocate: allocateAddressAction,
            nextFree: nextFreeAddressAction,
          }}
        />
      </section>

      <HistoryList
        entries={history.items}
        title={t('history')}
        moreHref={
          history.nextCursor
            ? `/networks/${id}?historyCursor=${encodeURIComponent(history.nextCursor)}`
            : null
        }
      />
    </div>
  );
}
