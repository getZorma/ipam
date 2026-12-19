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
import type { VpnConflictDto } from '@/server/contracts/vpn';

/** Überschneidungen zwischen verbundenen Standorten (reine Darstellung). */
export function ConflictTable({
  conflicts,
  linkTunnels = true,
}: {
  conflicts: readonly VpnConflictDto[];
  linkTunnels?: boolean;
}) {
  const t = useTranslations('vpn');
  if (conflicts.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('overlap.none')}</p>;
  }
  return (
    <Table data-testid="vpn-conflict-table">
      <TableHeader>
        <TableRow>
          <TableHead>{t('columns.sites')}</TableHead>
          <TableHead>CIDR A</TableHead>
          <TableHead>CIDR B</TableHead>
          <TableHead>{t('columns.type')}</TableHead>
          <TableHead>{t('overlap.tunnels')}</TableHead>
          <TableHead>{t('columns.status')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {conflicts.map((c) => (
          <TableRow key={`${c.siteA.id}-${c.siteB.id}-${c.cidrA}-${c.cidrB}`}>
            <TableCell>{t('overlap.between', { a: c.siteA.code, b: c.siteB.code })}</TableCell>
            <TableCell className="font-mono text-xs">{c.cidrA}</TableCell>
            <TableCell className="font-mono text-xs">{c.cidrB}</TableCell>
            <TableCell>{t(`conflictKind.${c.kind}`)}</TableCell>
            <TableCell className="space-x-2">
              {c.tunnelIds.map((id) =>
                linkTunnels ? (
                  <Link key={id} className="hover:underline" href={`/vpn/tunnels/${id}`}>
                    #{id}
                  </Link>
                ) : (
                  <span key={id}>#{id}</span>
                ),
              )}
            </TableCell>
            <TableCell>
              {c.overridden ? (
                <Badge variant="outline">{t('overlap.overridden')}</Badge>
              ) : (
                <Badge variant="destructive">{t('overlap.open')}</Badge>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
