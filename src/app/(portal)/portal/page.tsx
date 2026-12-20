import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { UsageMeter } from '@/components/ipam/portal/usage-meter';
import { PortalNetworkList } from '@/components/ipam/portal/network-list';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requirePortalPage } from '@/server/authz/actor';
import type { CustomerCustomerDto } from '@/server/contracts/customers';
import { withMockFallback } from '@/server/mocks/fallback';
import { addressService } from '@/server/services/address';
import { customerService } from '@/server/services/customer';
import { prefixService } from '@/server/services/prefix';
import { statsService } from '@/server/services/stats';
import { mockCustomerAddresses, mockCustomerNetworks, mockCustomerStats } from './_mocks';
import { getActiveCustomerId } from './_lib/load';

export async function generateMetadata() {
  const t = await getTranslations('portal.home');
  return { title: t('title') };
}

/** Übersicht: meine Netze, meine Einzel-IPs, Auslastung – ausschließlich Kunden-DTOs. */
export default async function Page() {
  const t = await getTranslations('portal.home');
  const actor = await requirePortalPage();
  const customerId = await getActiveCustomerId(actor);

  const [customer, stats, networks, addresses] = await Promise.all([
    withMockFallback<CustomerCustomerDto>(
      () => customerService.get(actor, customerId),
      () => ({ id: customerId, customerNo: 'K10001', name: 'Kunde A GmbH' }),
    ),
    withMockFallback(
      () => statsService.customer(actor, customerId),
      () => mockCustomerStats,
    ),
    withMockFallback(
      () =>
        prefixService.list(actor, {
          kind: 'network',
          customerId,
          withUsage: true,
          limit: 5,
        }),
      () => ({ items: mockCustomerNetworks, nextCursor: null }),
    ),
    withMockFallback(
      () => addressService.list(actor, { assignedOnly: true, customerId, limit: 5 }),
      () => ({ items: mockCustomerAddresses, nextCursor: null }),
    ),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('welcome', { name: customer.name })}
        description={t('customerLabel', { name: customer.customerNo })}
      />

      <section aria-labelledby="usage-title" className="grid gap-4 sm:grid-cols-2">
        <h2 id="usage-title" className="sr-only">
          {t('usage')}
        </h2>
        {stats.families.map((family) => (
          <Card key={family.family}>
            <CardHeader>
              <CardTitle>{t(family.family === 4 ? 'ipv4' : 'ipv6')}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2">
              <p className="text-sm text-muted-foreground">
                {t('networkCount', { count: family.networkCount })}
              </p>
              <UsageMeter usage={family.usage} />
            </CardContent>
          </Card>
        ))}
      </section>

      <Card>
        <CardHeader>
          <CardTitle>{t('networks')}</CardTitle>
          <CardAction>
            <Button asChild size="sm" variant="outline">
              <Link href="/portal/networks">{t('viewAll')}</Link>
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          {networks.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noNetworks')}</p>
          ) : (
            <PortalNetworkList networks={networks.items} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('addresses')}</CardTitle>
          <CardAction>
            <Button asChild size="sm" variant="outline">
              <Link href="/portal/addresses">{t('viewAll')}</Link>
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          {addresses.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noAddresses')}</p>
          ) : (
            <ul className="grid gap-1 text-sm">
              {addresses.items.map((address) => (
                <li key={address.id} className="flex flex-wrap items-center gap-3">
                  <span className="ip-text font-medium">{address.address}</span>
                  <span>{address.hostname}</span>
                  <span className="text-muted-foreground">{address.description}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
