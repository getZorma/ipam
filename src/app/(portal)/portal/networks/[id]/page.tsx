import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { AddressTable } from '@/components/ipam/address';
import { HistoryList } from '@/components/ipam/history';
import { NetworkSettingsCard } from '@/components/ipam/network';
import { Badge } from '@/components/ui/badge';
import { requirePortalPage } from '@/server/authz/actor';
import { networkAddressQuerySchema } from '@/server/contracts/addresses';
import { ADDRESS_STATUSES } from '@/server/contracts/enums';
import { ForbiddenError } from '@/server/errors';
import { withMockFallback } from '@/server/mocks/fallback';
import { addressService } from '@/server/services/address';
import { auditService } from '@/server/services/audit';
import { networkService } from '@/server/services/network';
import {
  allocateAddressAction,
  bulkAddressAction,
  createAddressAction,
  nextFreeAddressAction,
  releaseAddressAction,
  updateAddressAction,
} from '../../_actions/address-actions';
import { firstParam, orNotFound, parseIdParam } from '../../_lib/load';
import { mockCustomerAddressView, mockOwnAddressView, mockOwnNetwork } from '../../_mocks';
import { mockNetworkForCustomer } from '@/server/mocks/fixtures';

export async function generateMetadata() {
  const t = await getTranslations('portal.network');
  return { title: t('title') };
}

/**
 * Netzseite im Portal: Adressen pflegen (dieselben Komponenten wie bei den Betreibern, gesteuert
 * über `capabilities`), Netzeinstellungen nur lesbar – es gibt hier weder einen
 * Bearbeiten-Knopf noch eine Action für Netzeinstellungen oder Gateways.
 */
export default async function Page(props: PageProps<'/portal/networks/[id]'>) {
  const t = await getTranslations('portal.network');
  const actor = await requirePortalPage();
  const id = await parseIdParam(props.params);
  const rawQuery = await props.searchParams;
  const status = firstParam(rawQuery.status);
  const query = networkAddressQuerySchema.parse({
    cursor: firstParam(rawQuery.cursor),
    q: firstParam(rawQuery.q) || undefined,
    status: (ADDRESS_STATUSES as readonly string[]).includes(status ?? '') ? status : undefined,
    limit: 500,
  });

  // Mock: Netz 6 = geteiltes Netz, alle anderen = eigenes Netz.
  const mockShared = id === 6;
  const network = await orNotFound(() =>
    withMockFallback(
      () => networkService.get(actor, id),
      () =>
        mockShared
          ? mockNetworkForCustomer
          : { ...mockOwnNetwork, prefix: { ...mockOwnNetwork.prefix, id } },
    ),
  );
  const [view, history] = await Promise.all([
    orNotFound(() =>
      withMockFallback(
        () => addressService.networkView(actor, id, query),
        () => (mockShared ? mockCustomerAddressView : mockOwnAddressView),
      ),
    ),
    // Geteilte Netze: Kunden sehen das Netz, aber nicht dessen Verlauf (403) – dann entfällt der Abschnitt.
    withMockFallback(
      () =>
        auditService
          .history(actor, 'network', id, { limit: 20, cursor: firstParam(rawQuery.historyCursor) })
          .catch((error: unknown) => {
            if (error instanceof ForbiddenError) return null;
            throw error;
          }),
      () => (mockShared ? null : { items: [], nextCursor: null }),
    ),
  ]);

  const { prefix, capabilities } = network;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('title')}
        breadcrumbs={[
          { label: t('breadcrumbNetworks'), href: '/portal/networks' },
          { label: <span className="ip-text">{prefix.cidr}</span> },
        ]}
        meta={
          <>
            <span className="ip-text text-lg">{prefix.cidr}</span>
            {prefix.name ? <span className="text-muted-foreground">{prefix.name}</span> : null}
            {network.shared ? <Badge variant="secondary">{t('shared')}</Badge> : null}
          </>
        }
        description={network.shared ? t('sharedHint') : undefined}
      />

      {/* Einstellungen nur lesbar: kein `editHref` ⇒ kein Bearbeiten-Knopf. */}
      <NetworkSettingsCard network={network} />

      <section aria-labelledby="addresses-title" className="flex flex-col gap-3">
        <h2 id="addresses-title" className="text-lg font-medium">
          {t('addresses')}
        </h2>
        <AddressTable
          networkId={id}
          networkCidr={prefix.cidr}
          view={view}
          capabilities={capabilities}
          userType="customer"
          allowGrid={!network.shared}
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

      {history ? (
        <HistoryList
          entries={history.items}
          title={t('history')}
          entityHref={() => null}
          moreHref={
            history.nextCursor
              ? `/portal/networks/${id}?historyCursor=${encodeURIComponent(history.nextCursor)}`
              : null
          }
        />
      ) : null}
    </div>
  );
}
