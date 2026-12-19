import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import type { VpnTunnelStatus } from '@/server/contracts/enums';

const STATUS_VARIANT: Record<VpnTunnelStatus, 'default' | 'secondary' | 'outline' | 'ghost'> = {
  active: 'default',
  planned: 'secondary',
  disabled: 'outline',
  decommissioned: 'ghost',
};

export function TunnelStatusBadge({ status }: { status: VpnTunnelStatus }) {
  const t = useTranslations('vpn.status');
  return (
    <Badge variant={STATUS_VARIANT[status]} data-status={status}>
      {t(status)}
    </Badge>
  );
}

export function ConflictCountBadge({ count }: { count: number }) {
  const t = useTranslations('vpn.tunnel');
  if (count === 0) return <span className="text-muted-foreground">–</span>;
  return (
    <Badge variant="destructive" title={t('conflictCount', { count })}>
      {count}
    </Badge>
  );
}
