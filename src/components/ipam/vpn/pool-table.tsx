'use client';

import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import {
  DataTable,
  type DataTableColumn,
  createDataTableColumns,
} from '@/components/common/data-table';
import { IpText } from '@/components/common/ip-text';
import { EmptyState } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { formatPercent } from '@/lib/client/format';
import type { VpnPoolDto } from '@/server/contracts/vpn';
import { RowActionButton } from './row-action-button';
import type { VpnAction } from './types';

const col = createDataTableColumns<VpnPoolDto>();

/** Pools mit Belegung; Zeilenaktionen nur mit `actions` (Schreibrecht, globaler Scope). */
export function PoolTable({
  pools,
  actions,
}: {
  pools: readonly VpnPoolDto[];
  actions?: { remove: VpnAction<unknown>; setDefault: VpnAction<unknown> };
}) {
  const t = useTranslations('vpn.pool');
  const tc = useTranslations('common.actions');
  const columns = useMemo<DataTableColumn<VpnPoolDto>[]>(
    () =>
      col.columns([
        col.accessor('name', {
          header: t('name'),
          cell: ({ row }) => (
            <div className="flex flex-col">
              <span className="font-medium">
                {row.original.name}{' '}
                {row.original.isDefault ? <Badge variant="secondary">{t('default')}</Badge> : null}
              </span>
              {row.original.description ? (
                <span className="text-xs text-muted-foreground">{row.original.description}</span>
              ) : null}
            </div>
          ),
        }),
        col.display({
          id: 'prefix',
          header: t('prefix'),
          cell: ({ row }) => <IpText>{row.original.prefix.cidr}</IpText>,
        }),
        col.accessor('allocPrefixLen', {
          header: t('allocPrefixLen'),
          cell: ({ getValue }) => `/${getValue()}`,
        }),
        col.display({
          id: 'usage',
          header: t('usage'),
          meta: { className: 'w-48' },
          cell: ({ row }) =>
            row.original.usage?.percent != null ? (
              <div className="flex items-center gap-2">
                <Progress value={row.original.usage.percent} aria-label={t('usage')} />
                <span className="text-xs tabular-nums">
                  {formatPercent(row.original.usage.percent)}
                </span>
              </div>
            ) : null,
        }),
        ...(actions
          ? [
              col.display({
                id: 'actions',
                header: '',
                meta: { align: 'end' },
                cell: ({ row }) => (
                  <span className="inline-flex gap-2">
                    {!row.original.isDefault ? (
                      <RowActionButton
                        action={actions.setDefault}
                        input={{ id: row.original.id }}
                        label={t('isDefault')}
                        successMessage={t('isDefault')}
                      />
                    ) : null}
                    <RowActionButton
                      action={actions.remove}
                      input={{ id: row.original.id }}
                      label={tc('delete')}
                      confirm={`${row.original.name} (${row.original.prefix.cidr})`}
                      successMessage={t('deleted')}
                      variant="destructive"
                    />
                  </span>
                ),
              }),
            ]
          : []),
      ]),
    [t, tc, actions],
  );
  return (
    <DataTable
      data={pools}
      columns={columns}
      getRowId={(row) => String(row.id)}
      caption={t('title')}
      emptyState={<EmptyState title={t('none')} />}
      sortable={false}
    />
  );
}
