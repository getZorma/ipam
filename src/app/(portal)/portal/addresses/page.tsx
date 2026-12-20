import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { AddressTable } from '@/components/ipam/address';
import { requirePortalPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { CUSTOMER_EDITABLE_ADDRESS_FIELDS } from '@/server/contracts/addresses';
import { PAGE_LIMIT_DEFAULT } from '@/server/contracts/common';
import { ADDRESS_STATUSES } from '@/server/contracts/enums';
import type { NetworkCapabilities } from '@/server/contracts/networks';
import { withMockFallback } from '@/server/mocks/fallback';
import { addressService } from '@/server/services/address';
import { prefixService } from '@/server/services/prefix';
import { updateAddressAction } from '../_actions/address-actions';
import { firstParam, getActiveCustomerId } from '../_lib/load';
import { mockCustomerAddresses } from '../_mocks';

export async function generateMetadata() {
  const t = await getTranslations('portal.addresses');
  return { title: t('title') };
}

/**
 * „Meine Einzel-IPs“: einzeln zugewiesene Adressen (auch in geteilten Netzen). Der Kunde ändert
 * nur Hostname und Beschreibung (Matrix Zeile 10) – Anlegen/Freigeben gibt es hier nicht.
 */
export default async function Page(props: PageProps<'/portal/addresses'>) {
  const t = await getTranslations('portal.addresses');
  const actor = await requirePortalPage();
  const customerId = await getActiveCustomerId(actor);
  const query = await props.searchParams;
  const status = firstParam(query.status);

  const page = await withMockFallback(
    () =>
      addressService.list(actor, {
        assignedOnly: true,
        customerId,
        q: firstParam(query.q)?.trim().slice(0, 100) || undefined,
        status: (ADDRESS_STATUSES as readonly string[]).includes(status ?? '')
          ? (status as (typeof ADDRESS_STATUSES)[number])
          : undefined,
        cursor: firstParam(query.cursor),
        limit: PAGE_LIMIT_DEFAULT,
      }),
    () => ({ items: mockCustomerAddresses, nextCursor: null }),
  );

  // Kunden-DTOs tragen nur die Netz-ID: CIDR je Netz für die Netz-Spalte nachladen.
  const networkIds = [...new Set(page.items.map((address) => address.networkId))];
  const labels = Object.fromEntries(
    await Promise.all(
      networkIds.map(async (id) => {
        const prefix = await withMockFallback(
          () => prefixService.get(actor, id),
          () => ({ cidr: '10.1.3.0/24' }),
        ).catch(() => null);
        return [id, prefix?.cidr ?? `#${id}`] as const;
      }),
    ),
  );

  const editableFields = can(actor, 'address.edit_assigned')
    ? CUSTOMER_EDITABLE_ADDRESS_FIELDS.filter(
        (field) => field === 'hostname' || field === 'description',
      )
    : [];
  // Nur zur Bedienführung; der Service prüft jede Änderung am Objekt neu.
  const capabilities: NetworkCapabilities = {
    canEditNetwork: false,
    canEditGateways: false,
    canWriteAddresses: false,
    canAllocateAddress: false,
    canAssignCustomer: false,
    canSeeStaffFields: false,
    canImportAddresses: false,
    editableAddressFields: [...editableFields],
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('title')} description={t('description')} />
      {page.items.length === 0 && !firstParam(query.q) && !firstParam(query.status) ? (
        <EmptyState title={t('empty')} />
      ) : (
        <AddressTable
          networkId={0}
          networkCidr=""
          view={{
            rows: page.items.map((address) => ({ type: 'address' as const, address })),
            nextCursor: page.nextCursor,
          }}
          capabilities={capabilities}
          userType="customer"
          allowGrid={false}
          showNetwork
          networkLabels={labels}
          networkHref={(networkId) => `/portal/networks/${networkId}`}
          callbacks={{ update: updateAddressAction }}
        />
      )}
    </div>
  );
}
