import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { PrefixCustomerDto } from '@/server/contracts/prefixes';
import { UsageMeter } from './usage-meter';

export interface PortalNetworkListProps {
  networks: readonly PrefixCustomerDto[];
  /** Basis-Link der Netzseite (Standard `/portal/networks`). */
  basePath?: string;
  /** Link „Weitere laden“ (Keyset-Cursor), `null` = letzte Seite. */
  moreHref?: string | null;
}

/** „Meine Netze“: Tabelle mit Link auf die Adresspflege. Reine Komponente mit Kunden-DTOs. */
export function PortalNetworkList({
  networks,
  basePath = '/portal/networks',
  moreHref = null,
}: PortalNetworkListProps) {
  const t = useTranslations('portal.networks');
  if (networks.length === 0) return <EmptyState title={t('empty')} />;
  return (
    <div className="flex flex-col gap-3" data-testid="portal-network-list">
      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('cidr')}</TableHead>
              <TableHead>{t('name')}</TableHead>
              <TableHead>{t('site')}</TableHead>
              <TableHead>{t('status')}</TableHead>
              <TableHead>{t('usage')}</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">{t('open')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {networks.map((network) => (
              <TableRow key={network.id}>
                <TableCell className="ip-text">
                  <Link href={`${basePath}/${network.id}`} className="font-medium hover:underline">
                    {network.cidr}
                  </Link>
                </TableCell>
                <TableCell>{network.name}</TableCell>
                <TableCell>{network.site?.name}</TableCell>
                <TableCell>
                  <Badge variant="outline">{t(`status_${network.status}`)}</Badge>
                </TableCell>
                <TableCell>
                  <UsageMeter usage={network.usage} />
                </TableCell>
                <TableCell>
                  <Button asChild size="xs" variant="outline">
                    <Link href={`${basePath}/${network.id}`}>{t('open')}</Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {moreHref ? (
        <div className="flex justify-center">
          <Button asChild variant="outline" size="sm">
            <Link href={moreHref}>{t('more')}</Link>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
