import { Plus } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { CustomerFormDialog } from '@/components/ipam/customer/customer-form-dialog';
import { CustomersTable } from '@/components/ipam/customer/customers-table';
import { ListFilter } from '@/components/ipam/site/list-filter';
import { PageNav } from '@/components/ipam/site/page-nav';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { CUSTOMER_STATUSES } from '@/server/contracts';
import { customerService } from '@/server/services/customer';
import { createCustomerAction } from './actions';

export async function generateMetadata() {
  const t = await getTranslations('customers');
  return { title: t('title') };
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function CustomersPage({ searchParams }: PageProps<'/customers'>) {
  const actor = await requireStaffPage();
  const t = await getTranslations('customers');
  const params = await searchParams;
  const q = first(params.q)?.trim() || undefined;
  const cursor = first(params.cursor);
  const statusParam = first(params.status);
  const status = CUSTOMER_STATUSES.find((s) => s === statusParam);
  const canCreate = can(actor, 'customer.write', { siteId: null });
  const includeDeleted = can(actor, 'customer.delete') && first(params.deleted) === '1';

  const page = await customerService.list(actor, { q, cursor, status, includeDeleted, limit: 50 });

  const href = (extra: Record<string, string | undefined>) => {
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    if (status) query.set('status', status);
    if (includeDeleted) query.set('deleted', '1');
    for (const [key, value] of Object.entries(extra)) if (value) query.set(key, value);
    const qs = query.toString();
    return qs ? `/customers?${qs}` : '/customers';
  };

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </div>
        {canCreate ? (
          <CustomerFormDialog
            action={createCustomerAction}
            trigger={
              <Button>
                <Plus aria-hidden />
                {t('actions.create')}
              </Button>
            }
          />
        ) : null}
      </header>

      <ListFilter
        action="/customers"
        q={q}
        searchLabel={t('list.search')}
        submitLabel={t('list.search')}
        extra={
          <>
            <NativeSelect
              name="status"
              defaultValue={status ?? ''}
              aria-label={t('columns.status')}
            >
              <NativeSelectOption value="">{t('list.allStatuses')}</NativeSelectOption>
              {CUSTOMER_STATUSES.map((s) => (
                <NativeSelectOption key={s} value={s}>
                  {t(`status.${s}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {can(actor, 'customer.delete') ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="deleted" value="1" defaultChecked={includeDeleted} />
                {t('list.showDeleted')}
              </label>
            ) : null}
          </>
        }
      />

      <CustomersTable
        customers={page.items}
        emptyText={q || status ? t('list.emptyFiltered') : t('list.empty')}
      />
      <PageNav
        firstHref={cursor ? href({}) : null}
        nextHref={page.nextCursor ? href({ cursor: page.nextCursor }) : null}
        labels={{ first: t('list.first'), next: t('list.next') }}
      />
    </section>
  );
}
