import { Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import type { AddressStatus } from '@/server/contracts/enums';
import { cn } from '@/lib/utils';

const STATUS_CLASS: Record<AddressStatus, string> = {
  assigned: 'border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  reserved: 'border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300',
  dhcp: 'border-transparent bg-sky-500/15 text-sky-700 dark:text-sky-300',
  gateway: 'border-transparent bg-violet-500/15 text-violet-700 dark:text-violet-300',
};

/** Farbcodierung für Tabelle und Raster (Klassen für die Rasterzelle). */
export const STATUS_CELL_CLASS: Record<AddressStatus | 'free' | 'unusable', string> = {
  assigned: 'bg-emerald-500/70 text-white hover:bg-emerald-500',
  reserved: 'bg-amber-500/70 text-white hover:bg-amber-500',
  dhcp: 'bg-sky-500/60 text-white hover:bg-sky-500/80',
  gateway: 'bg-violet-500/70 text-white hover:bg-violet-500',
  free: 'bg-muted text-muted-foreground hover:bg-muted/60',
  unusable: 'bg-muted/30 text-muted-foreground/50',
};

export function AddressStatusBadge({
  status,
  className,
}: {
  status: AddressStatus;
  className?: string;
}) {
  const t = useTranslations('addresses.status');
  return (
    <Badge variant="outline" className={cn(STATUS_CLASS[status], className)} data-status={status}>
      {status === 'gateway' ? <Lock className="size-3" aria-hidden /> : null}
      {t(status)}
    </Badge>
  );
}
