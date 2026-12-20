'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import {
  type DataTableColumn,
  DataTable,
  createDataTableColumns,
} from '@/components/common/data-table';
import { EmptyState } from '@/components/common/states';
import type { PrefixStaffDto } from '@/server/contracts/prefixes';
import { KindBadge, StatusBadge, prefixHref } from './prefix-meta';
import { PrefixUsage } from './prefix-usage';

const col = createDataTableColumns<PrefixStaffDto>();

/** Direkte Kinder eines Containers (sortiert nach Startadresse, wie vom Service geliefert). */
export function PrefixChildrenTable({
  rows,
  emptyAction,
}: {
  rows: PrefixStaffDto[];
  emptyAction?: React.ReactNode;
}) {
  const t = useTranslations('prefixes');
  const columns = useMemo<DataTableColumn<PrefixStaffDto>[]>(
    () =>
      col.columns([
        col.display({
          id: 'prefix',
          header: t('columns.prefix'),
          enableSorting: false,
          cell: ({ row }) => (
            <Link
              href={prefixHref(row.original)}
              className="ip-text font-medium underline-offset-4 hover:underline"
            >
              {row.original.cidr}
            </Link>
          ),
        }),
        col.display({
          id: 'kind',
          header: t('columns.kind'),
          enableSorting: false,
          cell: ({ row }) => <KindBadge kind={row.original.kind} />,
        }),
        col.accessor((row) => row.name ?? '', {
          id: 'name',
          header: t('columns.name'),
          cell: ({ row }) => (
            <span className="flex items-center gap-1.5">
              {row.original.name}
              <StatusBadge status={row.original.status} />
            </span>
          ),
        }),
        col.accessor((row) => row.site?.code ?? '', { id: 'site', header: t('columns.site') }),
        col.accessor((row) => row.effectiveCustomer?.label ?? '', {
          id: 'customer',
          header: t('columns.customer'),
        }),
        col.display({
          id: 'usage',
          header: t('columns.usage'),
          enableSorting: false,
          cell: ({ row }) => (
            <PrefixUsage usage={row.original.usage} family={row.original.family} compact />
          ),
        }),
      ]),
    [t],
  );

  return (
    <DataTable
      data={rows}
      columns={columns}
      getRowId={(row) => String(row.id)}
      caption={t('detail.children')}
      emptyState={
        <EmptyState
          title={t('detail.childrenEmpty')}
          description={t('detail.childrenEmptyHint')}
          action={emptyAction}
          className="border-0"
        />
      }
    />
  );
}
