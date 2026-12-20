'use client';

import { ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import {
  DataTable,
  type DataTableColumn,
  createDataTableColumns,
} from '@/components/common/data-table';
import { EmptyState } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import type { CustomerStaffDto } from '@/server/contracts/customers';

const col = createDataTableColumns<CustomerStaffDto>();

/** Kundenliste für Betreiber (mit Status, Kennzahlen und 2FA-Erzwingung). */
export function CustomersTable({
  customers,
  emptyText,
}: {
  customers: readonly CustomerStaffDto[];
  emptyText: string;
}) {
  const t = useTranslations('customers');
  const columns = useMemo<DataTableColumn<CustomerStaffDto>[]>(
    () =>
      col.columns([
        col.accessor('customerNo', {
          header: t('columns.customerNo'),
          cell: (c) => (
            <Link
              href={`/customers/${c.row.original.id}`}
              className="ip-text font-medium underline-offset-4 hover:underline"
            >
              {c.getValue()}
            </Link>
          ),
        }),
        col.accessor('name', {
          header: t('columns.name'),
          cell: (c) => (
            <>
              {c.getValue()}
              {c.row.original.require2fa ? (
                <ShieldCheck
                  className="ml-1.5 inline size-3.5 text-muted-foreground"
                  aria-label={t('summary.twoFactorOn')}
                />
              ) : null}
              {c.row.original.deletedAt ? (
                <Badge variant="secondary" className="ml-2">
                  {t('deletedBadge')}
                </Badge>
              ) : null}
            </>
          ),
        }),
        col.accessor('status', {
          header: t('columns.status'),
          cell: (c) => (
            <Badge variant={c.getValue() === 'suspended' ? 'destructive' : 'outline'}>
              {t(`status.${c.getValue()}`)}
            </Badge>
          ),
        }),
        col.accessor((customer) => customer.contactEmail ?? '', {
          id: 'contact',
          header: t('columns.contact'),
          cell: (c) => <span className="text-muted-foreground">{c.getValue() || '–'}</span>,
        }),
        col.accessor((customer) => customer.prefixCount ?? 0, {
          id: 'networks',
          header: t('columns.networks'),
          meta: { align: 'end' },
        }),
        col.accessor((customer) => customer.addressCount ?? 0, {
          id: 'addresses',
          header: t('columns.addresses'),
          meta: { align: 'end' },
        }),
        col.accessor((customer) => customer.userCount ?? 0, {
          id: 'users',
          header: t('columns.users'),
          meta: { align: 'end' },
        }),
      ]),
    [t],
  );
  return (
    <DataTable
      data={customers}
      columns={columns}
      getRowId={(customer) => String(customer.id)}
      caption={t('title')}
      emptyState={<EmptyState title={emptyText} className="border-0" />}
    />
  );
}
