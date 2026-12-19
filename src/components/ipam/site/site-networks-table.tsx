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
import type { PrefixStaffDto } from '@/server/contracts/prefixes';

/** Prefixe und Netze eines Standorts (Reiter „Netze“). Container führen in die Prefix-Verwaltung. */
export function SiteNetworksTable({ prefixes }: { prefixes: readonly PrefixStaffDto[] }) {
  const t = useTranslations('sites.networks');
  if (prefixes.length === 0) {
    return (
      <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
        {t('empty')}
      </p>
    );
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('cidr')}</TableHead>
          <TableHead>{t('name')}</TableHead>
          <TableHead>{t('kind')}</TableHead>
          <TableHead>{t('customer')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {prefixes.map((prefix) => (
          <TableRow key={prefix.id}>
            <TableCell className="font-mono">
              <Link
                href={
                  prefix.kind === 'network' ? `/networks/${prefix.id}` : `/prefixes/${prefix.id}`
                }
                className="underline-offset-4 hover:underline"
              >
                {prefix.cidr}
              </Link>
            </TableCell>
            <TableCell>{prefix.name ?? '–'}</TableCell>
            <TableCell>
              <Badge variant="outline">
                {prefix.kind === 'network' ? t('network') : t('container')}
              </Badge>
            </TableCell>
            <TableCell>
              {prefix.effectiveCustomer ? (
                <Link
                  href={`/customers/${prefix.effectiveCustomer.id}`}
                  className="underline-offset-4 hover:underline"
                >
                  {prefix.effectiveCustomer.label}
                </Link>
              ) : (
                '–'
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
