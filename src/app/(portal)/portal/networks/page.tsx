import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { PortalNetworkList } from '@/components/ipam/portal/network-list';
import { requirePortalPage } from '@/server/authz/actor';
import { PAGE_LIMIT_DEFAULT } from '@/server/contracts/common';
import { withMockFallback } from '@/server/mocks/fallback';
import { prefixService } from '@/server/services/prefix';
import { mockCustomerNetworks } from '../_mocks';
import { firstParam, getActiveCustomerId } from '../_lib/load';

export async function generateMetadata() {
  const t = await getTranslations('portal.networks');
  return { title: t('title') };
}

/** „Meine Netze“ – Liste der dem Kunden zugewiesenen (bzw. sichtbaren) Netze. */
export default async function Page(props: PageProps<'/portal/networks'>) {
  const t = await getTranslations('portal.networks');
  const actor = await requirePortalPage();
  const customerId = await getActiveCustomerId(actor);
  const query = await props.searchParams;
  const q = firstParam(query.q)?.trim().slice(0, 100) || undefined;
  const cursor = firstParam(query.cursor);

  const page = await withMockFallback(
    () =>
      prefixService.list(actor, {
        kind: 'network',
        customerId,
        withUsage: true,
        q,
        cursor,
        limit: PAGE_LIMIT_DEFAULT,
      }),
    () => ({
      items: mockCustomerNetworks.filter(
        (network) => !q || network.cidr.includes(q) || (network.name ?? '').includes(q),
      ),
      nextCursor: null,
    }),
  );

  const moreHref = page.nextCursor
    ? `/portal/networks?${new URLSearchParams({ ...(q ? { q } : {}), cursor: page.nextCursor })}`
    : null;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('title')} description={t('description')} />
      <form role="search" className="flex gap-2">
        <input
          name="q"
          defaultValue={q ?? ''}
          placeholder={t('search')}
          aria-label={t('search')}
          className="h-8 w-72 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </form>
      <PortalNetworkList networks={page.items} moreHref={moreHref} />
    </div>
  );
}
