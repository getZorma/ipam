import { Boxes, Network } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import type { PrefixStaffDto } from '@/server/contracts/prefixes';
import { cn } from '@/lib/utils';

export function KindBadge({
  kind,
  className,
}: {
  kind: PrefixStaffDto['kind'];
  className?: string;
}) {
  const t = useTranslations('prefixes.kind');
  const Icon = kind === 'container' ? Boxes : Network;
  return (
    <Badge
      variant={kind === 'container' ? 'outline' : 'secondary'}
      className={cn('font-normal', className)}
    >
      <Icon aria-hidden />
      {t(kind)}
    </Badge>
  );
}

export function StatusBadge({ status }: { status: PrefixStaffDto['status'] }) {
  const t = useTranslations('prefixes.status');
  if (status === 'active') return null;
  return (
    <Badge
      variant="outline"
      className={cn(
        'font-normal',
        status === 'reserved' ? 'border-info/50 text-info' : 'border-warning/50 text-warning',
      )}
    >
      {t(status)}
    </Badge>
  );
}

/** Zielseite eines Prefix: Container → Container-Seite, Netz → Adresspflege (AP-12). */
export const prefixHref = (p: Pick<PrefixStaffDto, 'id' | 'kind'>): string =>
  p.kind === 'network' ? `/networks/${p.id}` : `/prefixes/${p.id}`;
