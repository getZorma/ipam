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
import type { SiteRef, VlanDto } from '@/server/contracts/sites';
import { type VlanActions, VlanRowActions } from './vlan-row-actions';

export function VlansTable({
  vlans,
  sites,
  actions,
  showSite = true,
  emptyText,
}: {
  vlans: readonly VlanDto[];
  sites: readonly SiteRef[];
  /** Nur mit Recht `vlan.write` übergeben. */
  actions?: VlanActions;
  showSite?: boolean;
  emptyText: string;
}) {
  const t = useTranslations('vlans');
  if (vlans.length === 0) {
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
          {showSite ? <TableHead>{t('columns.site')}</TableHead> : null}
          <TableHead>{t('columns.vid')}</TableHead>
          <TableHead>{t('columns.name')}</TableHead>
          <TableHead>{t('columns.description')}</TableHead>
          <TableHead className="text-right">{t('columns.networks')}</TableHead>
          {actions ? <TableHead className="w-0" /> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {vlans.map((vlan) => (
          <TableRow key={vlan.id} data-testid={`vlan-row-${vlan.site.code}-${vlan.vid}`}>
            {showSite ? (
              <TableCell className="font-mono">
                <Link
                  href={`/sites/${vlan.site.id}`}
                  className="underline-offset-4 hover:underline"
                >
                  {vlan.site.code}
                </Link>
              </TableCell>
            ) : null}
            <TableCell className="font-mono">{vlan.vid}</TableCell>
            <TableCell>
              {vlan.name}
              {vlan.deletedAt ? (
                <Badge variant="secondary" className="ml-2">
                  {t('deletedBadge')}
                </Badge>
              ) : null}
            </TableCell>
            <TableCell className="text-muted-foreground">{vlan.description ?? '–'}</TableCell>
            <TableCell className="text-right tabular-nums">{vlan.networkCount ?? 0}</TableCell>
            {actions ? (
              <TableCell>
                <VlanRowActions vlan={vlan} sites={sites} actions={actions} />
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
