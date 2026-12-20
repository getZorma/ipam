import { useFormatter, useTranslations } from 'next-intl';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { SiteDto } from '@/server/contracts/sites';

/** Stammdaten eines Standorts (Reiter „Übersicht“). */
export function SiteOverview({ site }: { site: SiteDto }) {
  const t = useTranslations('sites');
  const format = useFormatter();
  const address = [site.street, [site.zip, site.city].filter(Boolean).join(' '), site.country]
    .filter(Boolean)
    .join(', ');
  const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium' });
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>{t('overview.address')}</CardTitle>
        </CardHeader>
        <CardContent className="text-sm">
          {address || <span className="text-muted-foreground">{t('overview.noAddress')}</span>}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('fields.description')}</CardTitle>
        </CardHeader>
        <CardContent className="text-sm whitespace-pre-wrap">
          {site.description ?? (
            <span className="text-muted-foreground">{t('overview.noDescription')}</span>
          )}
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground md:col-span-2">
        {t('overview.created', { date: date(site.createdAt) })} ·{' '}
        {t('overview.updated', { date: date(site.updatedAt) })}
      </p>
    </div>
  );
}
