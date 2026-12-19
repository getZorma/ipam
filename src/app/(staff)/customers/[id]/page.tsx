import { Plus } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AssignNetworkDialog } from '@/components/ipam/customer/assign-network-dialog';
import { CustomerAssignmentsTable } from '@/components/ipam/customer/customer-assignments-table';
import { CustomerHistory } from '@/components/ipam/customer/customer-history';
import { CustomerRowActions } from '@/components/ipam/customer/customer-row-actions';
import { CustomerSummary } from '@/components/ipam/customer/customer-summary';
import { CustomerUsersTable } from '@/components/ipam/customer/customer-users-table';
import { LinkTabs } from '@/components/ipam/site/link-tabs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import type { StaffActor } from '@/server/authz/types';
import { ForbiddenError, NotFoundError } from '@/server/errors';
import { withMockFallback } from '@/server/mocks/fallback';
import { assignmentService } from '@/server/services/assignment';
import { auditService } from '@/server/services/audit';
import { customerService } from '@/server/services/customer';
import { userService } from '@/server/services/user';
import {
  mockAddressAssignments,
  mockCustomerHistory,
  mockCustomerUsers,
  mockPrefixAssignments,
} from '../_mocks';
import { assignNetworkByCidrAction, releaseCustomerAction } from '../assignment-actions';
import { deleteCustomerAction, restoreCustomerAction, updateCustomerAction } from '../actions';

const TABS = ['networks', 'addresses', 'users', 'history'] as const;
type Tab = (typeof TABS)[number];
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function CustomerPage({ params, searchParams }: PageProps<'/customers/[id]'>) {
  const actor = await requireStaffPage();
  const t = await getTranslations('customers');
  const { id: rawId } = await params;
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();

  let customer;
  try {
    customer = await customerService.get(actor, id);
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ForbiddenError) notFound();
    throw error;
  }

  const canUsers = can(actor, 'customer_user.manage', { siteId: null, customerId: id });
  const visibleTabs = TABS.filter((tabId) => tabId !== 'users' || canUsers);
  const requested = first((await searchParams).tab);
  const tab: Tab = visibleTabs.find((tabId) => tabId === requested) ?? 'networks';
  const canWrite = can(actor, 'customer.write', { siteId: null, customerId: id });
  const canDelete = can(actor, 'customer.delete', { siteId: null, customerId: id });

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm">
            <Link
              href="/customers"
              className="text-muted-foreground underline-offset-4 hover:underline"
            >
              {t('title')}
            </Link>
          </p>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <span className="font-mono">{customer.customerNo}</span>
            <span>{customer.name}</span>
            {customer.deletedAt ? <Badge variant="secondary">{t('deletedBadge')}</Badge> : null}
          </h1>
        </div>
        {canWrite || canDelete ? (
          <CustomerRowActions
            customer={customer}
            can={{ write: canWrite, delete: canDelete }}
            redirectAfterDelete="/customers"
            actions={{
              update: updateCustomerAction,
              remove: deleteCustomerAction,
              restore: restoreCustomerAction,
            }}
          />
        ) : null}
      </header>

      <CustomerSummary customer={customer} />

      <LinkTabs
        label={customer.name}
        active={tab}
        tabs={visibleTabs.map((tabId) => ({
          id: tabId,
          label: t(`tabs.${tabId}`),
          href: `/customers/${id}?tab=${tabId}`,
        }))}
      />

      {tab === 'networks' ? (
        <NetworksTab
          actor={actor}
          customerId={id}
          customerName={customer.name}
          deleted={Boolean(customer.deletedAt)}
        />
      ) : null}
      {tab === 'addresses' ? (
        <AddressesTab actor={actor} customerId={id} customerName={customer.name} />
      ) : null}
      {tab === 'users' ? <UsersTab actor={actor} customerId={id} /> : null}
      {tab === 'history' ? <HistoryTab actor={actor} customerId={id} /> : null}
    </section>
  );
}

const assignmentQuery = (targetType: 'prefix' | 'address', active: boolean) => ({
  targetType,
  active,
  limit: 100,
});

async function NetworksTab({
  actor,
  customerId,
  customerName,
  deleted,
}: {
  actor: StaffActor;
  customerId: number;
  customerName: string;
  deleted: boolean;
}) {
  const t = await getTranslations('customers');
  const canAssign = can(actor, 'assignment.prefix') && !deleted;
  const [current, ended] = await Promise.all([
    withMockFallback(
      () => assignmentService.listForCustomer(actor, customerId, assignmentQuery('prefix', true)),
      () => ({ items: mockPrefixAssignments, nextCursor: null }),
    ),
    withMockFallback(
      () => assignmentService.listForCustomer(actor, customerId, assignmentQuery('prefix', false)),
      () => ({ items: [], nextCursor: null }),
    ),
  ]);
  return (
    <div className="grid gap-6">
      <div className="grid gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-medium">{t('networks.active')}</h2>
          {canAssign ? (
            <AssignNetworkDialog
              customerId={customerId}
              action={assignNetworkByCidrAction}
              trigger={
                <Button size="sm">
                  <Plus aria-hidden />
                  {t('assignNetwork.title')}
                </Button>
              }
            />
          ) : null}
        </div>
        <CustomerAssignmentsTable
          assignments={current.items}
          type="prefix"
          customerName={customerName}
          releaseAction={canAssign ? releaseCustomerAction : undefined}
          emptyText={t('networks.empty')}
        />
      </div>
      {ended.items.length > 0 ? (
        <div className="grid gap-3">
          <h2 className="text-base font-medium">{t('networks.history')}</h2>
          <CustomerAssignmentsTable
            assignments={ended.items}
            type="prefix"
            customerName={customerName}
            emptyText={t('networks.empty')}
          />
        </div>
      ) : null}
    </div>
  );
}

async function AddressesTab({
  actor,
  customerId,
  customerName,
}: {
  actor: StaffActor;
  customerId: number;
  customerName: string;
}) {
  const t = await getTranslations('customers');
  const canRelease = can(actor, 'assignment.address');
  const [current, ended] = await Promise.all([
    withMockFallback(
      () => assignmentService.listForCustomer(actor, customerId, assignmentQuery('address', true)),
      () => ({ items: mockAddressAssignments, nextCursor: null }),
    ),
    withMockFallback(
      () => assignmentService.listForCustomer(actor, customerId, assignmentQuery('address', false)),
      () => ({ items: [], nextCursor: null }),
    ),
  ]);
  return (
    <div className="grid gap-6">
      <CustomerAssignmentsTable
        assignments={current.items}
        type="address"
        customerName={customerName}
        releaseAction={canRelease ? releaseCustomerAction : undefined}
        emptyText={t('addresses.empty')}
      />
      {ended.items.length > 0 ? (
        <div className="grid gap-3">
          <h2 className="text-base font-medium">{t('networks.history')}</h2>
          <CustomerAssignmentsTable
            assignments={ended.items}
            type="address"
            customerName={customerName}
            emptyText={t('addresses.empty')}
          />
        </div>
      ) : null}
    </div>
  );
}

async function UsersTab({ actor, customerId }: { actor: StaffActor; customerId: number }) {
  const t = await getTranslations('customers');
  const page = await withMockFallback(
    () => userService.listCustomerUsers(actor, customerId, { limit: 100 }),
    () => ({ items: mockCustomerUsers, nextCursor: null }),
  );
  return (
    <CustomerUsersTable
      users={page.items}
      customerId={customerId}
      canManage
      emptyText={t('users.empty')}
    />
  );
}

async function HistoryTab({ actor, customerId }: { actor: StaffActor; customerId: number }) {
  const page = await withMockFallback(
    () => auditService.history(actor, 'customer', customerId, { limit: 50 }),
    () => ({ items: mockCustomerHistory, nextCursor: null }),
  );
  return <CustomerHistory entries={page.items} />;
}
