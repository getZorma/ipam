import { Plus } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { ListFilter } from '@/components/ipam/site/list-filter';
import { PageNav } from '@/components/ipam/site/page-nav';
import { CreateUserDialog } from '@/components/ipam/user/create-user-dialog';
import { UsersTable } from '@/components/ipam/user/users-table';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { USER_STATUSES, USER_TYPES } from '@/server/contracts';
import { ForbiddenError } from '@/server/errors';
import { customerService } from '@/server/services/customer';
import { siteService } from '@/server/services/site';
import { userService } from '@/server/services/user';
import { notFound } from 'next/navigation';
import { createUserAction } from './actions';

export async function generateMetadata() {
  const t = await getTranslations('users');
  return { title: t('title') };
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
const idOf = (value: string | undefined) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

export default async function UsersPage({ searchParams }: PageProps<'/admin/users'>) {
  const actor = await requireStaffPage();
  const t = await getTranslations('users');
  const tCommon = await getTranslations('common');
  const params = await searchParams;
  const q = first(params.q)?.trim() || undefined;
  const cursor = first(params.cursor);
  const type = USER_TYPES.find((v) => v === first(params.type));
  const status = USER_STATUSES.find((v) => v === first(params.status));
  const customerId = idOf(first(params.customerId));
  const canStaff = can(actor, 'user.manage');

  let page;
  try {
    page = await userService.list(actor, { q, cursor, type, status, customerId, limit: 50 });
  } catch (error) {
    if (error instanceof ForbiddenError) notFound();
    throw error;
  }
  const [customers, sites] = await Promise.all([
    customerService.listAll(actor),
    siteService.listAll(actor).catch(() => []),
  ]);

  const href = (extra: Record<string, string | undefined>) => {
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    if (type) query.set('type', type);
    if (status) query.set('status', status);
    if (customerId) query.set('customerId', String(customerId));
    for (const [key, value] of Object.entries(extra)) if (value) query.set(key, value);
    const qs = query.toString();
    return qs ? `/admin/users?${qs}` : '/admin/users';
  };

  return (
    <section className="flex flex-col gap-4">
      <PageHeader
        title={t('title')}
        description={t('description')}
        breadcrumbLabel={tCommon('layout.breadcrumb')}
        actions={
          <CreateUserDialog
            action={createUserAction}
            canCreateStaff={canStaff}
            customers={customers}
            sites={sites}
            defaultCustomerId={customerId}
            trigger={
              <Button>
                <Plus aria-hidden />
                {t('actions.create')}
              </Button>
            }
          />
        }
      />

      <ListFilter
        action="/admin/users"
        q={q}
        searchLabel={t('list.search')}
        submitLabel={tCommon('actions.search')}
        extra={
          <>
            {canStaff ? (
              <NativeSelect name="type" defaultValue={type ?? ''} aria-label={t('columns.type')}>
                <NativeSelectOption value="">{t('list.allTypes')}</NativeSelectOption>
                {USER_TYPES.map((v) => (
                  <NativeSelectOption key={v} value={v}>
                    {t(`types.${v}`)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            ) : null}
            <NativeSelect
              name="status"
              defaultValue={status ?? ''}
              aria-label={t('columns.status')}
            >
              <NativeSelectOption value="">{t('list.allStatuses')}</NativeSelectOption>
              {USER_STATUSES.map((v) => (
                <NativeSelectOption key={v} value={v}>
                  {t(`status.${v}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <NativeSelect
              name="customerId"
              defaultValue={customerId ? String(customerId) : ''}
              aria-label={t('columns.customer')}
            >
              <NativeSelectOption value="">{t('list.allCustomers')}</NativeSelectOption>
              {customers.map((c) => (
                <NativeSelectOption key={c.id} value={String(c.id)}>
                  {c.customerNo} – {c.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </>
        }
      />

      <UsersTable
        users={page.items}
        emptyText={q || type || status || customerId ? t('list.emptyFiltered') : t('list.empty')}
      />
      <PageNav
        firstHref={cursor ? href({}) : null}
        nextHref={page.nextCursor ? href({ cursor: page.nextCursor }) : null}
        labels={{ first: t('list.first'), next: t('list.next') }}
      />
    </section>
  );
}
