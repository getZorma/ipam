'use client';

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
import type { PrefixStaffDto } from '@/server/contracts/prefixes';

const col = createDataTableColumns<PrefixStaffDto>();

/** Prefixe und Netze eines Standorts (Reiter „Netze“). Container führen in die Prefix-Verwaltung. */
export function SiteNetworksTable({ prefixes }: { prefixes: readonly PrefixStaffDto[] }) {
  const t = useTranslations('sites.networks');
  const columns = useMemo<DataTableColumn<PrefixStaffDto>[]>(
    () =>
      col.columns([
        col.accessor('cidr', {
          header: t('cidr'),
          cell: (c) => (
            <Link
              href={
                c.row.original.kind === 'network'
                  ? `/networks/${c.row.original.id}`
                  : `/prefixes/${c.row.original.id}`
              }
              className="ip-text underline-offset-4 hover:underline"
            >
              {c.getValue()}
            </Link>
          ),
        }),
        col.accessor((prefix) => prefix.name ?? '', {
          id: 'name',
          header: t('name'),
          cell: (c) => c.getValue() || '–',
        }),
        col.accessor('kind', {
          header: t('kind'),
          cell: (c) => (
            <Badge variant="outline">
              {c.getValue() === 'network' ? t('network') : t('container')}
            </Badge>
          ),
        }),
        col.accessor((prefix) => prefix.effectiveCustomer?.label ?? '', {
          id: 'customer',
          header: t('customer'),
          cell: (c) =>
            c.row.original.effectiveCustomer ? (
              <Link
                href={`/customers/${c.row.original.effectiveCustomer.id}`}
                className="underline-offset-4 hover:underline"
              >
                {c.getValue()}
              </Link>
            ) : (
              '–'
            ),
        }),
      ]),
    [t],
  );
  return (
    <DataTable
      data={prefixes}
      columns={columns}
      getRowId={(prefix) => String(prefix.id)}
      caption={t('cidr')}
      emptyState={<EmptyState title={t('empty')} className="border-0" />}
    />
  );
}
