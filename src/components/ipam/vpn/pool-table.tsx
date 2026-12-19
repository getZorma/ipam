import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { VpnPoolDto } from '@/server/contracts/vpn';

/** Pools mit Belegung (reine Darstellung); `actions` rendert die Zeilenaktionen. */
export function PoolTable({
  pools,
  actions,
}: {
  pools: readonly VpnPoolDto[];
  actions?: (pool: VpnPoolDto) => ReactNode;
}) {
  const t = useTranslations('vpn.pool');
  if (pools.length === 0) return <p className="text-sm text-muted-foreground">{t('none')}</p>;
  return (
    <Table data-testid="vpn-pool-table">
      <TableHeader>
        <TableRow>
          <TableHead>{t('name')}</TableHead>
          <TableHead>{t('prefix')}</TableHead>
          <TableHead>{t('allocPrefixLen')}</TableHead>
          <TableHead className="w-48">{t('usage')}</TableHead>
          {actions ? <TableHead /> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {pools.map((pool) => (
          <TableRow key={pool.id}>
            <TableCell className="font-medium">
              {pool.name}{' '}
              {pool.isDefault ? <Badge variant="secondary">{t('default')}</Badge> : null}
              {pool.description ? (
                <p className="text-xs text-muted-foreground">{pool.description}</p>
              ) : null}
            </TableCell>
            <TableCell className="font-mono text-xs">{pool.prefix.cidr}</TableCell>
            <TableCell>/{pool.allocPrefixLen}</TableCell>
            <TableCell>
              {pool.usage?.percent != null ? (
                <div className="flex items-center gap-2">
                  <Progress value={pool.usage.percent} aria-label={t('usage')} />
                  <span className="text-xs tabular-nums">{pool.usage.percent} %</span>
                </div>
              ) : null}
            </TableCell>
            {actions ? (
              <TableCell className="space-x-2 text-right">{actions(pool)}</TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
