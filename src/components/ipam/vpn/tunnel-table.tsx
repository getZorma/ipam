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
import type { VpnTunnelDto } from '@/server/contracts/vpn';
import { ConflictCountBadge, TunnelStatusBadge } from './vpn-badges';

const col = createDataTableColumns<VpnTunnelDto>();

/** Tunnelliste (reine Darstellung, Daten als Props). */
export function TunnelTable({ tunnels }: { tunnels: readonly VpnTunnelDto[] }) {
  const t = useTranslations('vpn');
  const columns = useMemo<DataTableColumn<VpnTunnelDto>[]>(
    () =>
      col.columns([
        col.accessor('name', {
          header: t('columns.name'),
          cell: ({ row }) => (
            <Link className="font-medium hover:underline" href={`/vpn/tunnels/${row.original.id}`}>
              {row.original.name}
            </Link>
          ),
        }),
        col.accessor('type', {
          header: t('columns.type'),
          cell: ({ getValue }) => t(`type.${getValue()}`),
        }),
        col.display({
          id: 'sites',
          header: t('columns.sites'),
          cell: ({ row }) => `${row.original.siteA.code} ↔ ${row.original.siteB.code}`,
        }),
        col.accessor('status', {
          header: t('columns.status'),
          cell: ({ getValue }) => <TunnelStatusBadge status={getValue()} />,
        }),
        col.display({
          id: 'transfer',
          header: t('columns.transfer'),
          cell: ({ row }) =>
            row.original.transferPrefix ? (
              <IpText>{row.original.transferPrefix.cidr}</IpText>
            ) : (
              <span className="text-muted-foreground">{t('tunnel.noTransfer')}</span>
            ),
        }),
        col.accessor('transit', {
          header: t('columns.transit'),
          cell: ({ getValue }) => (getValue() ? '✓' : ''),
        }),
        col.accessor('conflictCount', {
          header: t('columns.conflicts'),
          meta: { align: 'end' },
          cell: ({ getValue }) => <ConflictCountBadge count={getValue()} />,
        }),
      ]),
    [t],
  );
  return (
    <DataTable
      data={tunnels}
      columns={columns}
      getRowId={(row) => String(row.id)}
      caption={t('title')}
      emptyState={<EmptyState title={t('noTunnels')} />}
    />
  );
}
