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
import { Badge } from '@/components/ui/badge';
import type { UserStaffDto } from '@/server/contracts/users';
import { RoleBadges } from './role-badges';

const col = createDataTableColumns<UserStaffDto>();

/** Benutzerliste der Betreiberansicht (Betreiber und Kundenbenutzer). */
export function UsersTable({
  users,
  emptyText,
}: {
  users: readonly UserStaffDto[];
  emptyText: string;
}) {
  const t = useTranslations('users');
  const format = useFormatter();
  const columns = useMemo<DataTableColumn<UserStaffDto>[]>(
    () =>
      col.columns([
        col.accessor('displayName', {
          header: t('columns.name'),
          cell: (c) => (
            <div className="flex flex-col">
              <Link
                href={`/admin/users/${c.row.original.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {c.getValue()}
              </Link>
              <span className="text-xs text-muted-foreground">{c.row.original.email}</span>
            </div>
          ),
        }),
        col.accessor('type', {
          header: t('columns.type'),
          cell: (c) => <Badge variant="outline">{t(`types.${c.getValue()}`)}</Badge>,
        }),
        col.accessor((user) => user.customer?.label ?? '', {
          id: 'customer',
          header: t('columns.customer'),
          cell: (c) =>
            c.row.original.customer ? (
              <Link
                href={`/customers/${c.row.original.customer.id}`}
                className="underline-offset-4 hover:underline"
              >
                {c.getValue()}
              </Link>
            ) : (
              '–'
            ),
        }),
        col.display({
          id: 'roles',
          header: t('columns.roles'),
          enableSorting: false,
          cell: (c) => <RoleBadges roles={c.row.original.roles} />,
        }),
        col.accessor('status', {
          header: t('columns.status'),
          cell: (c) => (
            <Badge variant={c.getValue() === 'active' ? 'outline' : 'secondary'}>
              {t(`status.${c.getValue()}`)}
            </Badge>
          ),
        }),
        col.accessor((user) => user.lastLoginAt ?? '', {
          id: 'lastLogin',
          header: t('columns.lastLogin'),
          cell: (c) =>
            c.getValue()
              ? format.dateTime(new Date(c.getValue()), { dateStyle: 'medium', timeStyle: 'short' })
              : t('never'),
        }),
      ]),
    [t, format],
  );
  return (
    <DataTable
      data={users}
      columns={columns}
      getRowId={(user) => String(user.id)}
      caption={t('title')}
      emptyState={<EmptyState title={emptyText} className="border-0" />}
    />
  );
}
