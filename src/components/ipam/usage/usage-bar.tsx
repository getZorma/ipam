import { AlertTriangle } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { formatCount, formatPercent } from '@/lib/client/format';
import { cn } from '@/lib/utils';
import type { UsageDto } from '@/server/contracts/prefixes';

/** Ab diesen Werten gilt die Auslastung als hoch bzw. kritisch (Text + Symbol, nie nur Farbe). */
export const USAGE_HIGH = 75;
export const USAGE_CRITICAL = 90;

export type UsageLevel = 'normal' | 'high' | 'critical';

export function usageLevel(percent: number | null): UsageLevel {
  if (percent === null) return 'normal';
  if (percent >= USAGE_CRITICAL) return 'critical';
  if (percent >= USAGE_HIGH) return 'high';
  return 'normal';
}

const FILL: Record<UsageLevel, string> = {
  normal: 'bg-primary',
  high: 'bg-warning',
  critical: 'bg-destructive',
};
const TRACK: Record<UsageLevel, string> = {
  normal: 'bg-primary/15',
  high: 'bg-warning/20',
  critical: 'bg-destructive/15',
};

/**
 * Auslastung als Meter (A §3.4). IPv4-Netze und Container zeigen Balken und Prozent;
 * IPv6-Netze (`unit = 'count'`) nur die Anzahl belegter Adressen – ein Prozentwert ist bei /64
 * bedeutungslos. Hohe Werte tragen zusätzlich Symbol und Text.
 */
export function UsageBar({
  usage,
  showCounts = true,
  className,
}: {
  usage: UsageDto;
  /** „137 von 254“ unter dem Balken. */
  showCounts?: boolean;
  className?: string;
}) {
  const t = useTranslations('dashboard.usage');
  const locale = useLocale();

  if (usage.unit === 'count' || usage.percent === null) {
    return (
      <span className={cn('text-sm tabular-nums', className)} data-testid="usage-count">
        {t('count', { used: formatCount(usage.used, locale) })}
      </span>
    );
  }

  const level = usageLevel(usage.percent);
  const percent = formatPercent(usage.percent, locale);
  return (
    <div
      className={cn('flex min-w-32 flex-col gap-1', className)}
      data-testid="usage-bar"
      data-level={level}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium tabular-nums">{t('percent', { percent })}</span>
        {level !== 'normal' ? (
          <span
            className={cn(
              'inline-flex items-center gap-1',
              level === 'critical'
                ? 'text-destructive'
                : 'text-warning-foreground dark:text-warning',
            )}
          >
            <AlertTriangle className="size-3" aria-hidden />
            {t(level)}
          </span>
        ) : null}
      </div>
      <div
        role="meter"
        aria-label={t('label')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={usage.percent}
        aria-valuetext={percent}
        className={cn('h-1.5 w-full overflow-hidden rounded-full', TRACK[level])}
      >
        <div
          className={cn('h-full rounded-full', FILL[level])}
          style={{ width: `${Math.min(100, Math.max(usage.percent > 0 ? 1 : 0, usage.percent))}%` }}
        />
      </div>
      {showCounts && usage.total !== null ? (
        <span className="text-xs text-muted-foreground tabular-nums">
          {t('ofTotal', {
            used: formatCount(usage.used, locale),
            total: formatCount(usage.total, locale),
          })}
        </span>
      ) : null}
    </div>
  );
}
