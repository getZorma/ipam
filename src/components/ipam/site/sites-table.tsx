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
import type { SiteDto } from '@/server/contracts/sites';
import { type SiteActions, SiteRowActions } from './site-row-actions';

const col = createDataTableColumns<SiteDto>();

/** Standortliste. `actions` nur übergeben, wenn der Akteur schreiben darf. */
export function SitesTable({
  sites,
  actions,
  emptyText,
}: {
  sites: readonly SiteDto[];
  actions?: SiteActions;
  emptyText: string;
}) {
  const t = useTranslations('sites');
  const columns = useMemo<DataTableColumn<SiteDto>[]>(
    () =>
      col.columns([
        col.accessor('code', {
          header: t('columns.code'),
          cell: (c) => (
            <Link
              href={`/sites/${c.row.original.id}`}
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
              {c.row.original.deletedAt ? (
                <Badge variant="secondary" className="ml-2">
                  {t('deletedBadge')}
                </Badge>
              ) : null}
            </>
          ),
        }),
        col.accessor((site) => [site.zip, site.city].filter(Boolean).join(' '), {
          id: 'city',
          header: t('columns.city'),
          cell: (c) => c.getValue() || '–',
        }),
        col.accessor((site) => site.country ?? '', {
          id: 'country',
          header: t('columns.country'),
          cell: (c) => c.getValue() || '–',
        }),
        ...(actions
          ? [
              col.display({
                id: 'actions',
                header: () => <span className="sr-only">{t('actions.open')}</span>,
                enableSorting: false,
                meta: { align: 'end' },
                cell: (c) => <SiteRowActions site={c.row.original} actions={actions} />,
              }),
            ]
          : []),
      ]),
    [t, actions],
  );
  return (
    <DataTable
      data={sites}
      columns={columns}
      getRowId={(site) => String(site.id)}
      caption={t('title')}
      emptyState={<EmptyState title={emptyText} className="border-0" />}
    />
  );
}
