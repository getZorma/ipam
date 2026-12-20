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

const col = createDataTableColumns<UserStaffDto>();

/** Benutzer eines Kunden (Reiter „Benutzer“); die Verwaltung liegt unter `/admin/users` (AP-06). */
export function CustomerUsersTable({
  users,
  customerId,
  canManage,
  emptyText,
}: {
  users: readonly UserStaffDto[];
  customerId: number;
  canManage: boolean;
  emptyText: string;
}) {
  const t = useTranslations('customers.users');
  const tRoles = useTranslations('users.roles');
  const format = useFormatter();

  const columns = useMemo<DataTableColumn<UserStaffDto>[]>(
    () =>
      col.columns([
        col.accessor('displayName', {
          header: t('name'),
          cell: (c) => <span className="font-medium">{c.getValue()}</span>,
        }),
        col.accessor('email', { header: t('email') }),
        col.accessor(
          (user) =>
            user.roles
              .filter((r) => r.scope.type === 'customer' && r.scope.customerId === customerId)
              .map((r) => tRoles(r.role))
              .join(', '),
          { id: 'role', header: t('role'), cell: (c) => c.getValue() || '–' },
        ),
        col.accessor('status', {
          header: t('status'),
          cell: (c) => (
            <Badge variant={c.getValue() === 'active' ? 'outline' : 'secondary'}>
              {c.getValue()}
            </Badge>
          ),
        }),
        col.accessor((user) => user.lastLoginAt ?? '', {
          id: 'lastLogin',
          header: t('lastLogin'),
          cell: (c) =>
            c.getValue()
              ? format.dateTime(new Date(c.getValue()), { dateStyle: 'medium', timeStyle: 'short' })
              : t('never'),
        }),
      ]),
    [t, tRoles, format, customerId],
  );

  return (
    <div className="grid gap-3">
      {canManage ? (
        <p className="text-sm">
          <Link
            href={`/admin/users?customerId=${customerId}`}
            className="underline underline-offset-4"
          >
            {t('manage')}
          </Link>
        </p>
      ) : null}
      <DataTable
        data={users}
        columns={columns}
        getRowId={(user) => String(user.id)}
        caption={t('manage')}
        emptyState={<EmptyState title={emptyText} className="border-0" />}
      />
    </div>
  );
}
