'use client';

import { ArchiveRestore } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  type DataTableColumn,
  DataTable,
  createDataTableColumns,
} from '@/components/common/data-table';
import { EmptyState } from '@/components/common/states';
import { useServerAction } from '@/components/common/use-server-action';
import { Button } from '@/components/ui/button';
import type { PrefixStaffDto } from '@/server/contracts/prefixes';
import { KindBadge } from './prefix-meta';
import type { PrefixActions } from './types';

const col = createDataTableColumns<PrefixStaffDto>();

/** Papierkorb: Wiederherstellen prüft am Server die Überschneidung neu. */
export function TrashTable({
  rows,
  restore,
  canRestore,
}: {
  rows: PrefixStaffDto[];
  restore: PrefixActions['restore'];
  canRestore: boolean;
}) {
  const t = useTranslations('prefixes');
  const locale = useLocale();
  const router = useRouter();
  const [busy, setBusy] = useState<number | null>(null);
  const action = useServerAction(restore, { successMessage: false, refreshOnSuccess: true });

  const run = async (row: PrefixStaffDto) => {
    setBusy(row.id);
    const result = await action.run({ id: row.id });
    setBusy(null);
    if (!result.ok) return;
    if ('mock' in result.data) {
      toast.info(t('trash.restoreSuccess', { cidr: row.cidr }));
      return;
    }
    const gateways = result.data.suggestedGateways.length;
    toast.success(t('trash.restoreSuccess', { cidr: row.cidr }), {
      description: gateways > 0 ? t('trash.restoreGateways', { count: gateways }) : undefined,
      action:
        gateways > 0
          ? {
              label: t('trash.reviewGateways'),
              onClick: () => router.push(`/networks/${row.id}/edit`),
            }
          : undefined,
    });
  };

  const columns = useMemo<DataTableColumn<PrefixStaffDto>[]>(
    () =>
      col.columns([
        col.accessor('cidr', {
          header: t('columns.prefix'),
          cell: ({ getValue }) => <span className="ip-text font-medium">{getValue()}</span>,
        }),
        col.display({
          id: 'kind',
          header: t('columns.kind'),
          enableSorting: false,
          cell: ({ row }) => <KindBadge kind={row.original.kind} />,
        }),
        col.accessor((row) => row.name ?? '', { id: 'name', header: t('columns.name') }),
        col.accessor((row) => row.site?.code ?? '', { id: 'site', header: t('columns.site') }),
        col.accessor((row) => row.deletedAt ?? '', {
          id: 'deletedAt',
          header: t('columns.deletedAt'),
          cell: ({ row }) =>
            row.original.deletedAt ? (
              <time dateTime={row.original.deletedAt} className="tabular text-muted-foreground">
                {new Intl.DateTimeFormat(locale, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                  timeZone: 'Europe/Berlin',
                }).format(new Date(row.original.deletedAt))}
              </time>
            ) : null,
        }),
        ...(canRestore
          ? [
              col.display({
                id: 'actions',
                header: () => <span className="sr-only">{t('columns.actions')}</span>,
                enableSorting: false,
                meta: { align: 'end' as const },
                cell: ({ row }) => (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`${t('trash.restore')} ${row.original.cidr}`}
                    disabled={busy !== null}
                    onClick={() => run(row.original)}
                  >
                    <ArchiveRestore data-icon="inline-start" aria-hidden />
                    {t('trash.restore')}
                  </Button>
                ),
              }),
            ]
          : []),
      ]),
    // `run` greift über `busy` auf den Zustand zu – die Spalten müssen ihn sehen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, locale, canRestore, busy],
  );

  return (
    <DataTable
      data={rows}
      columns={columns}
      getRowId={(row) => String(row.id)}
      caption={t('trash.caption')}
      initialSorting={[{ id: 'deletedAt', desc: true }]}
      emptyState={
        <EmptyState
          title={t('trash.empty')}
          description={t('trash.emptyHint')}
          className="border-0"
        />
      }
    />
  );
}
