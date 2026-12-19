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
import type { SiteDto } from '@/server/contracts/sites';
import { type SiteActions, SiteRowActions } from './site-row-actions';

/** Standortliste. `actions` nur übergeben, wenn der Akteur schreiben darf. */
export function SitesTable({
  sites,
  actions,
  emptyText,
}: {
  sites: readonly SiteDto[];
  actions?: SiteActions;
  emptyText: string;
}) {
  const t = useTranslations('sites');
  if (sites.length === 0) {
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
          <TableHead>{t('columns.code')}</TableHead>
          <TableHead>{t('columns.name')}</TableHead>
          <TableHead>{t('columns.city')}</TableHead>
          <TableHead>{t('columns.country')}</TableHead>
          {actions ? (
            <TableHead className="w-0">
              <span className="sr-only">{t('actions.open')}</span>
            </TableHead>
          ) : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {sites.map((site) => (
          <TableRow key={site.id} data-testid={`site-row-${site.code}`}>
            <TableCell className="font-mono">
              <Link
                href={`/sites/${site.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {site.code}
              </Link>
            </TableCell>
            <TableCell>
              {site.name}
              {site.deletedAt ? (
                <Badge variant="secondary" className="ml-2">
                  {t('deletedBadge')}
                </Badge>
              ) : null}
            </TableCell>
            <TableCell>{[site.zip, site.city].filter(Boolean).join(' ') || '–'}</TableCell>
            <TableCell>{site.country ?? '–'}</TableCell>
            {actions ? (
              <TableCell className="text-right">
                <SiteRowActions site={site} actions={actions} />
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
