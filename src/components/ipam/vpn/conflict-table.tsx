'use client';

import Link from 'next/link';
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
import type { VpnConflictDto } from '@/server/contracts/vpn';

const col = createDataTableColumns<VpnConflictDto>();

const conflictId = (c: VpnConflictDto) => `${c.siteA.id}-${c.siteB.id}-${c.cidrA}-${c.cidrB}`;

/** Überschneidungen zwischen verbundenen Standorten (reine Darstellung). */
export function ConflictTable({
  conflicts,
  linkTunnels = true,
}: {
  conflicts: readonly VpnConflictDto[];
  linkTunnels?: boolean;
}) {
  const t = useTranslations('vpn');
  const columns = useMemo<DataTableColumn<VpnConflictDto>[]>(
    () =>
      col.columns([
        col.display({
          id: 'sites',
          header: t('columns.sites'),
          cell: ({ row }) =>
            t('overlap.between', { a: row.original.siteA.code, b: row.original.siteB.code }),
        }),
        col.accessor('cidrA', {
          header: 'CIDR A',
          cell: ({ getValue }) => <IpText>{getValue()}</IpText>,
        }),
        col.accessor('cidrB', {
          header: 'CIDR B',
          cell: ({ getValue }) => <IpText>{getValue()}</IpText>,
        }),
        col.accessor('kind', {
          header: t('columns.type'),
          cell: ({ getValue }) => t(`conflictKind.${getValue()}`),
        }),
        col.display({
          id: 'tunnels',
          header: t('overlap.tunnels'),
          cell: ({ row }) => (
            <span className="space-x-2">
              {row.original.tunnelIds.map((id) =>
                linkTunnels ? (
                  <Link key={id} className="hover:underline" href={`/vpn/tunnels/${id}`}>
                    #{id}
                  </Link>
                ) : (
                  <span key={id}>#{id}</span>
                ),
              )}
            </span>
          ),
        }),
        col.accessor('overridden', {
          header: t('columns.status'),
          cell: ({ getValue }) =>
            getValue() ? (
              <Badge variant="outline">{t('overlap.overridden')}</Badge>
            ) : (
              <Badge variant="destructive">{t('overlap.open')}</Badge>
            ),
        }),
      ]),
    [t, linkTunnels],
  );
  return (
    <DataTable
      data={conflicts}
      columns={columns}
      getRowId={conflictId}
      caption={t('conflicts')}
      emptyState={<EmptyState title={t('overlap.none')} />}
    />
  );
}
