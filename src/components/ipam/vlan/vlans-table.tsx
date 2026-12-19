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
import type { SiteRef, VlanDto } from '@/server/contracts/sites';
import { type VlanActions, VlanRowActions } from './vlan-row-actions';

const col = createDataTableColumns<VlanDto>();

export function VlansTable({
  vlans,
  sites,
  actions,
  showSite = true,
  emptyText,
}: {
  vlans: readonly VlanDto[];
  sites: readonly SiteRef[];
  /** Nur mit Recht `vlan.write` übergeben. */
  actions?: VlanActions;
  showSite?: boolean;
  emptyText: string;
}) {
  const t = useTranslations('vlans');
  const columns = useMemo<DataTableColumn<VlanDto>[]>(
    () =>
      col.columns([
        ...(showSite
          ? [
              col.accessor((vlan) => vlan.site.code, {
                id: 'site',
                header: t('columns.site'),
                cell: (c) => (
                  <Link
                    href={`/sites/${c.row.original.site.id}`}
                    className="ip-text underline-offset-4 hover:underline"
                  >
                    {c.getValue()}
                  </Link>
                ),
              }),
            ]
          : []),
        col.accessor('vid', {
          header: t('columns.vid'),
          cell: (c) => <span className="ip-text">{c.getValue()}</span>,
        }),
        col.accessor('name', {
          header: t('columns.name'),
          cell: (c) => (
            <>
              {c.getValue()}
              {c.row.original.deletedAt ? (
                <Badge variant="secondary" className="ml-2">
                  {t('deletedBadge')}
                </Badge>
              ) : null}
            </>
          ),
        }),
        col.accessor((vlan) => vlan.description ?? '', {
          id: 'description',
          header: t('columns.description'),
          cell: (c) => <span className="text-muted-foreground">{c.getValue() || '–'}</span>,
        }),
        col.accessor((vlan) => vlan.networkCount ?? 0, {
          id: 'networks',
          header: t('columns.networks'),
          meta: { align: 'end' },
        }),
        ...(actions
          ? [
              col.display({
                id: 'actions',
                header: () => <span className="sr-only">{t('actions.edit')}</span>,
                enableSorting: false,
                meta: { align: 'end' },
                cell: (c) => (
                  <VlanRowActions vlan={c.row.original} sites={sites} actions={actions} />
                ),
              }),
            ]
          : []),
      ]),
    [t, showSite, actions, sites],
  );
  return (
    <DataTable
      data={vlans}
      columns={columns}
      getRowId={(vlan) => String(vlan.id)}
      caption={t('title')}
      emptyState={<EmptyState title={emptyText} className="border-0" />}
    />
  );
}
