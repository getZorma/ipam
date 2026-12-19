import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { VpnTunnelDto } from '@/server/contracts/vpn';
import { ConflictCountBadge, TunnelStatusBadge } from './vpn-badges';

/** Tunnelliste (reine Darstellung). */
export function TunnelTable({ tunnels }: { tunnels: readonly VpnTunnelDto[] }) {
  const t = useTranslations('vpn');
  if (tunnels.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('noTunnels')}</p>;
  }
  return (
    <Table data-testid="vpn-tunnel-table">
      <TableHeader>
        <TableRow>
          <TableHead>{t('columns.name')}</TableHead>
          <TableHead>{t('columns.type')}</TableHead>
          <TableHead>{t('columns.sites')}</TableHead>
          <TableHead>{t('columns.status')}</TableHead>
          <TableHead>{t('columns.transfer')}</TableHead>
          <TableHead>{t('columns.transit')}</TableHead>
          <TableHead className="text-right">{t('columns.conflicts')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {tunnels.map((tunnel) => (
          <TableRow key={tunnel.id}>
            <TableCell className="font-medium">
              <Link className="hover:underline" href={`/vpn/tunnels/${tunnel.id}`}>
                {tunnel.name}
              </Link>
            </TableCell>
            <TableCell>{t(`type.${tunnel.type}`)}</TableCell>
            <TableCell>
              {tunnel.siteA.code} ↔ {tunnel.siteB.code}
            </TableCell>
            <TableCell>
              <TunnelStatusBadge status={tunnel.status} />
            </TableCell>
            <TableCell className="font-mono text-xs">
              {tunnel.transferPrefix?.cidr ?? (
                <span className="font-sans text-muted-foreground">{t('tunnel.noTransfer')}</span>
              )}
            </TableCell>
            <TableCell>{tunnel.transit ? '✓' : ''}</TableCell>
            <TableCell className="text-right">
              <ConflictCountBadge count={tunnel.conflictCount} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
