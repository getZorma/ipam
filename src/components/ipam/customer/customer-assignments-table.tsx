'use client';

import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { useMemo } from 'react';
import {
  DataTable,
  type DataTableColumn,
  createDataTableColumns,
} from '@/components/common/data-table';
import { EmptyState } from '@/components/common/states';
import { ReleaseAssignmentButton } from '@/components/ipam/assignment/assign-customer-dialog';
import type { ActionFn } from '@/components/ipam/site/dialog-shell';
import type { AssignmentStaffDto } from '@/server/contracts/assignments';

const col = createDataTableColumns<AssignmentStaffDto>();

/**
 * Zuweisungen eines Kunden – Netze oder Einzel-IPs. Laufende Zuweisungen lassen sich mit
 * `releaseAction` (und Recht `assignment.prefix`/`assignment.address`) beenden; beendete
 * Zeilen bleiben als Historie lesbar, auch wenn das Objekt inzwischen gelöscht ist.
 */
export function CustomerAssignmentsTable({
  assignments,
  type,
  releaseAction,
  customerName,
  emptyText,
}: {
  assignments: readonly AssignmentStaffDto[];
  type: 'prefix' | 'address';
  /** Nur übergeben, wenn der Akteur das Recht zum Entziehen hat. */
  releaseAction?: ActionFn;
  customerName: string;
  emptyText: string;
}) {
  const t = useTranslations('customers');
  const format = useFormatter();
  const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium' });

  const columns = useMemo<DataTableColumn<AssignmentStaffDto>[]>(
    () =>
      col.columns([
        col.accessor('range', {
          header: type === 'prefix' ? t('networks.range') : t('addresses.range'),
          cell: (c) => {
            const row = c.row.original;
            return type === 'prefix' && row.prefixId && !row.releasedAt ? (
              <Link
                href={`/networks/${row.prefixId}`}
                className="ip-text underline-offset-4 hover:underline"
              >
                {c.getValue()}
              </Link>
            ) : (
              <span className="ip-text">{c.getValue()}</span>
            );
          },
        }),
        col.accessor('assignedAt', {
          header: t('networks.assignedAt'),
          sortFn: 'datetime',
          cell: (c) => date(c.getValue()),
        }),
        col.accessor((row) => row.releasedAt ?? '', {
          id: 'releasedAt',
          header: t('networks.releasedAt'),
          cell: (c) => (c.getValue() ? date(c.getValue()) : '–'),
        }),
        ...(releaseAction
          ? [
              col.display({
                id: 'actions',
                header: () => <span className="sr-only">{t('networks.open')}</span>,
                enableSorting: false,
                meta: { align: 'end' },
                cell: (c) => {
                  const row = c.row.original;
                  const id = type === 'prefix' ? row.prefixId : row.addressId;
                  return id && !row.releasedAt ? (
                    <ReleaseAssignmentButton
                      target={{ type, id, label: row.range }}
                      customerName={customerName}
                      action={releaseAction}
                    />
                  ) : null;
                },
              }),
            ]
          : []),
      ]),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `date` hängt nur an `format`
    [t, type, releaseAction, customerName, format],
  );
  return (
    <DataTable
      data={assignments}
      columns={columns}
      getRowId={(row) => String(row.id)}
      caption={type === 'prefix' ? t('tabs.networks') : t('tabs.addresses')}
      emptyState={<EmptyState title={emptyText} className="border-0" />}
    />
  );
}
