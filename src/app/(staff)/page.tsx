import Link from 'next/link';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { IpText } from '@/components/common/ip-text';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { StatTile, UsageBar } from '@/components/ipam/usage';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatCount } from '@/lib/client/format';
import { requireStaffPage } from '@/server/authz/actor';
import type { AuditStaffDto } from '@/server/contracts/audit';
import { NotImplementedError } from '@/server/errors';
import { withMockFallback } from '@/server/mocks/fallback';
import { auditService, statsService } from '@/server/services';

export const metadata = { title: 'Übersicht' };

const RECENT = 10;

/** Letzte Änderungen (AP-03); bis zum Merge ohne Mocks `null` = „noch nicht verfügbar“. */
async function loadRecent(actor: Awaited<ReturnType<typeof requireStaffPage>>) {
  try {
    return await withMockFallback(
      () => auditService.recent(actor, RECENT) as Promise<AuditStaffDto[]>,
      () => [] as AuditStaffDto[],
    );
  } catch (error) {
    if (error instanceof NotImplementedError) return null;
    throw error;
  }
}

export default async function DashboardPage() {
  const actor = await requireStaffPage();
  const [stats, recent] = await Promise.all([statsService.overview(actor), loadRecent(actor)]);
  const t = await getTranslations('dashboard');
  const locale = await getLocale();
  const format = await getFormatter();
  const v4 = stats.families.find((f) => f.family === 4);
  const v6 = stats.families.find((f) => f.family === 6);

  return (
    <section className="flex flex-col gap-4">
      <PageHeader
        title={t('title')}
        description={t('description')}
        meta={
          <span className="text-xs text-muted-foreground">
            {t('generatedAt', {
              time: format.dateTime(new Date(stats.generatedAt), { timeStyle: 'short' }),
            })}
          </span>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="dashboard-kpis">
        {v4 ? (
          <StatTile label={t('tiles.usage')}>
            <UsageBar usage={v4.usage} />
          </StatTile>
        ) : null}
        {stats.families.map((family) => (
          <StatTile
            key={family.family}
            label={`${t('tiles.networks')} · ${t('family', { family: family.family })}`}
            value={formatCount(family.networkCount, locale)}
            hint={`${formatCount(family.containerCount, locale)} ${t('tiles.containers')}`}
          />
        ))}
        {v6 ? (
          <StatTile
            label={`${t('tiles.addresses')} · IPv6`}
            value={formatCount(v6.addressCount, locale)}
            hint={t('tiles.noPercent')}
          />
        ) : null}
        {v4 ? (
          <StatTile
            label={`${t('tiles.addresses')} · IPv4`}
            value={formatCount(v4.addressCount, locale)}
          />
        ) : null}
        {stats.siteCount !== null ? (
          <StatTile label={t('tiles.sites')} value={formatCount(stats.siteCount, locale)} />
        ) : null}
        {stats.customerCount !== null ? (
          <StatTile label={t('tiles.customers')} value={formatCount(stats.customerCount, locale)} />
        ) : null}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t('topNetworks.title')}</CardTitle>
          </CardHeader>
          <CardContent>
            {stats.topNetworks.length === 0 ? (
              <EmptyState title={t('topNetworks.empty')} />
            ) : (
              <ul className="flex flex-col gap-3" data-testid="dashboard-top-networks">
                {stats.topNetworks.map((network) => (
                  <li
                    key={network.id}
                    className="grid grid-cols-1 items-center gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,1fr)_12rem]"
                  >
                    <Link href={`/networks/${network.id}`} className="min-w-0 hover:underline">
                      <IpText>{network.cidr}</IpText>
                      {network.name ? (
                        <span className="ml-2 truncate text-sm text-muted-foreground">
                          {network.name}
                        </span>
                      ) : null}
                    </Link>
                    <UsageBar usage={network.usage} />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('recent.title')}</CardTitle>
          </CardHeader>
          <CardContent>
            {recent === null ? (
              <p className="text-sm text-muted-foreground">{t('recent.unavailable')}</p>
            ) : recent.length === 0 ? (
              <EmptyState title={t('recent.empty')} />
            ) : (
              <ul className="flex flex-col divide-y text-sm" data-testid="dashboard-recent">
                {recent.map((entry) => (
                  <li key={entry.id} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {format.dateTime(new Date(entry.ts), {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </span>
                    <span className="font-mono text-xs">{entry.action}</span>
                    {entry.entityLabel ? <IpText>{entry.entityLabel}</IpText> : null}
                    <span className="ml-auto text-xs text-muted-foreground">
                      {entry.actorLabel}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
