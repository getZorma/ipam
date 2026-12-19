import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { UserStaffDto } from '@/server/contracts/users';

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
      {users.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          {emptyText}
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('name')}</TableHead>
              <TableHead>{t('email')}</TableHead>
              <TableHead>{t('role')}</TableHead>
              <TableHead>{t('status')}</TableHead>
              <TableHead>{t('lastLogin')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.map((user) => (
              <TableRow key={user.id}>
                <TableCell className="font-medium">{user.displayName}</TableCell>
                <TableCell>{user.email}</TableCell>
                <TableCell>
                  {user.roles
                    .filter((r) => r.scope.type === 'customer' && r.scope.customerId === customerId)
                    .map((r) => tRoles(r.role))
                    .join(', ') || '–'}
                </TableCell>
                <TableCell>
                  <Badge variant={user.status === 'active' ? 'outline' : 'secondary'}>
                    {user.status}
                  </Badge>
                </TableCell>
                <TableCell>
                  {user.lastLoginAt
                    ? format.dateTime(new Date(user.lastLoginAt), {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })
                    : t('never')}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
