import { useFormatter, useTranslations } from 'next-intl';
import { Progress } from '@/components/ui/progress';
import { formatAddressCount } from '@/lib/client/format';
import type { UsageDto } from '@/server/contracts/prefixes';

/**
 * Kompakte Auslastungsanzeige für das Portal. IPv6-Netze (`unit = 'count'`) zeigen nur die
 * Anzahl belegter Adressen, keinen Prozentwert (A §3.4).
 */
export function UsageMeter({ usage }: { usage: UsageDto | undefined }) {
  const t = useTranslations('portal.usage');
  const format = useFormatter();
  if (!usage) return <span className="text-muted-foreground">–</span>;
  if (usage.unit === 'count' || usage.percent === null || usage.total === null) {
    return <span className="text-sm">{t('count', { used: formatAddressCount(usage.used) })}</span>;
  }
  const percent = format.number(usage.percent / 100, {
    style: 'percent',
    maximumFractionDigits: 1,
  });
  return (
    <div
      className="flex min-w-32 flex-col gap-1"
      title={t('used', {
        used: formatAddressCount(usage.used),
        total: formatAddressCount(usage.total),
      })}
    >
      <Progress value={Math.min(100, usage.percent)} aria-label={t('usedPercent', { percent })} />
      <span className="text-xs text-muted-foreground">{t('usedPercent', { percent })}</span>
    </div>
  );
}
