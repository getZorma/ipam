'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { useMemo } from 'react';
import {
  DataTable,
  type DataTableColumn,
  createDataTableColumns,
} from '@/components/common/data-table';
import { EmptyState } from '@/components/common/states';
import type { AuditStaffDto } from '@/server/contracts/audit';

const col = createDataTableColumns<AuditStaffDto>();

/**
 * Verlauf eines Kunden (Reiter „Historie“). Schlanke Fassung, bis `HistoryList` aus AP-03
 * gemergt ist; dann lässt sich dieser Reiter darauf umstellen.
 */
export function CustomerHistory({ entries }: { entries: readonly AuditStaffDto[] }) {
  const t = useTranslations('customers.history');
  const format = useFormatter();
  const columns = useMemo<DataTableColumn<AuditStaffDto>[]>(
    () =>
      col.columns([
        col.accessor('ts', {
          header: t('time'),
          sortFn: 'datetime',
          cell: (c) =>
            format.dateTime(new Date(c.getValue()), { dateStyle: 'medium', timeStyle: 'short' }),
        }),
        col.accessor('actorLabel', { header: t('actor') }),
        col.accessor('action', {
          header: t('action'),
          cell: (c) => (
            <>
              <span className="ip-text text-xs">{c.getValue()}</span>
              {c.row.original.entityLabel ? (
                <span className="ml-2 text-muted-foreground">{c.row.original.entityLabel}</span>
              ) : null}
            </>
          ),
        }),
      ]),
    [t, format],
  );
  return (
    <DataTable
      data={entries}
      columns={columns}
      getRowId={(entry) => String(entry.id)}
      caption={t('action')}
      initialSorting={[{ id: 'ts', desc: true }]}
      emptyState={<EmptyState title={t('empty')} className="border-0" />}
    />
  );
}
