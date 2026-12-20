import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { formatAddressCount } from '@/lib/client/format';
import { Button } from '@/components/ui/button';
import type { FreeBlockDto } from '@/server/contracts/prefixes';

/** Freie Blöcke eines Containers; „Netz anlegen“ führt nach `/networks/new` (AP-12). */
export function FreeBlocks({
  blocks,
  canCreateNetwork,
  failed = false,
}: {
  blocks: FreeBlockDto[];
  canCreateNetwork: boolean;
  failed?: boolean;
}) {
  const t = useTranslations('prefixes.detail');
  const locale = useLocale();
  if (failed) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {t('freeLoadFailed')}
      </p>
    );
  }
  if (blocks.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('freeBlocksEmpty')}</p>;
  }
  return (
    <ul className="divide-y divide-gridline rounded-lg border bg-card" aria-label={t('freeBlocks')}>
      {blocks.map((block) => (
        <li key={block.cidr} className="flex items-center gap-3 px-3 py-1.5 text-sm">
          <span className="ip-text min-w-0 flex-1 font-medium">{block.cidr}</span>
          <span className="tabular text-xs text-muted-foreground">
            {t('freeBlocksBlock', { size: formatAddressCount(block.size, locale) })}
          </span>
          {canCreateNetwork ? (
            <Button asChild variant="ghost" size="sm">
              <Link
                href={`/networks/new?cidr=${encodeURIComponent(block.cidr)}`}
                aria-label={`${t('networkFromBlock')} ${block.cidr}`}
              >
                {t('networkFromBlock')}
              </Link>
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
