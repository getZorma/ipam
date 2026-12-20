'use client';

import { useLocale, useTranslations } from 'next-intl';
import { formatAddressCount, formatCount, formatPercent } from '@/lib/client/format';
import { cn } from '@/lib/utils';
import type { UsageDto } from '@/server/contracts/prefixes';

/**
 * Auslastung eines Prefix: Balken + Text. IPv6 bekommt nie einen Prozentwert (Plan A §3.4) –
 * bei `unit = 'count'` nur die Anzahl, bei Containern „n von m /64-Netzen“.
 */
export function PrefixUsage({
  usage,
  family,
  compact = false,
  className,
}: {
  usage: UsageDto | undefined;
  family: 4 | 6;
  compact?: boolean;
  className?: string;
}) {
  const t = useTranslations('prefixes.usage');
  const locale = useLocale();
  if (!usage) return <span className="text-muted-foreground">{t('none')}</span>;

  const showPercent = family === 4 && usage.percent !== null && usage.total !== null;
  const percent = showPercent ? Math.min(100, Math.max(0, usage.percent!)) : null;
  const used = formatCount(usage.used, locale);
  const total = usage.total !== null ? formatAddressCount(usage.total, locale) : '';
  const text =
    usage.unit === 'count'
      ? t('count', { used: Number(usage.used) })
      : usage.unit === 'addresses'
        ? t('addresses', { used, total })
        : t(family === 6 ? 'childrenV6' : 'children', { used, total });
  const tone =
    percent === null
      ? 'bg-primary/60'
      : percent >= 90
        ? 'bg-destructive'
        : percent >= 75
          ? 'bg-warning'
          : 'bg-primary';

  return (
    <div className={cn('flex min-w-0 items-center gap-2', className)} data-testid="prefix-usage">
      {percent !== null ? (
        <div
          role="progressbar"
          aria-label={t('label')}
          aria-valuenow={Math.round(percent * 10) / 10}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuetext={text}
          className="h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-muted"
        >
          <div className={cn('h-full rounded-full', tone)} style={{ width: `${percent}%` }} />
        </div>
      ) : null}
      {percent !== null ? (
        <span className="tabular text-xs whitespace-nowrap text-muted-foreground">
          {formatPercent(percent, locale)}
        </span>
      ) : null}
      {compact ? (
        <span className="sr-only">{text}</span>
      ) : (
        <span className="tabular truncate text-xs text-muted-foreground">{text}</span>
      )}
    </div>
  );
}
