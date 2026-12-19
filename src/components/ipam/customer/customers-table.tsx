import { ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { CustomerStaffDto } from '@/server/contracts/customers';

/** Kundenliste für Betreiber (mit Status, Kennzahlen und 2FA-Erzwingung). */
export function CustomersTable({
  customers,
  emptyText,
}: {
  customers: readonly CustomerStaffDto[];
  emptyText: string;
}) {
  const t = useTranslations('customers');
  if (customers.length === 0) {
    return (
      <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
        {emptyText}
      </p>
    );
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('columns.customerNo')}</TableHead>
          <TableHead>{t('columns.name')}</TableHead>
          <TableHead>{t('columns.status')}</TableHead>
          <TableHead>{t('columns.contact')}</TableHead>
          <TableHead className="text-right">{t('columns.networks')}</TableHead>
          <TableHead className="text-right">{t('columns.addresses')}</TableHead>
          <TableHead className="text-right">{t('columns.users')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {customers.map((customer) => (
          <TableRow key={customer.id} data-testid={`customer-row-${customer.customerNo}`}>
            <TableCell className="font-mono">
              <Link
                href={`/customers/${customer.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {customer.customerNo}
              </Link>
            </TableCell>
            <TableCell>
              {customer.name}
              {customer.require2fa ? (
                <ShieldCheck
                  className="ml-1.5 inline size-3.5 text-muted-foreground"
                  aria-label={t('summary.twoFactorOn')}
                />
              ) : null}
              {customer.deletedAt ? (
                <Badge variant="secondary" className="ml-2">
                  {t('deletedBadge')}
                </Badge>
              ) : null}
            </TableCell>
            <TableCell>
              <Badge variant={customer.status === 'suspended' ? 'destructive' : 'outline'}>
                {t(`status.${customer.status}`)}
              </Badge>
            </TableCell>
            <TableCell className="text-muted-foreground">{customer.contactEmail ?? '–'}</TableCell>
            <TableCell className="text-right tabular-nums">{customer.prefixCount ?? 0}</TableCell>
            <TableCell className="text-right tabular-nums">{customer.addressCount ?? 0}</TableCell>
            <TableCell className="text-right tabular-nums">{customer.userCount ?? 0}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
