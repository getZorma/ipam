import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { TunnelTable } from '@/components/ipam/vpn/tunnel-table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { VPN_TUNNEL_STATUSES } from '@/server/contracts/enums';
import { vpnTunnelListQuerySchema } from '@/server/contracts/vpn';
import { vpnService } from '@/server/services';

export const metadata = { title: 'VPN-Tunnel' };

export default async function VpnPage(props: PageProps<'/vpn'>) {
  const actor = await requireStaffPage();
  if (!can(actor, 'vpn.read')) notFound();
  const t = await getTranslations('vpn');
  const raw = await props.searchParams;
  const parsed = vpnTunnelListQuerySchema.safeParse({
    status: typeof raw.status === 'string' && raw.status ? raw.status : undefined,
    q: typeof raw.q === 'string' && raw.q ? raw.q : undefined,
    cursor: typeof raw.cursor === 'string' ? raw.cursor : undefined,
  });
  const query = parsed.success ? parsed.data : vpnTunnelListQuerySchema.parse({});
  const [page, conflicts] = await Promise.all([
    vpnService.listTunnels(actor, query),
    vpnService.listConflicts(actor),
  ]);
  const openConflicts = conflicts.filter((c) => !c.overridden).length;
  const next = page.nextCursor
    ? `/vpn?${new URLSearchParams({ ...(query.status && { status: query.status }), ...(query.q && { q: query.q }), cursor: page.nextCursor })}`
    : null;

  return (
    <section className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
          <p className="max-w-2xl text-sm text-muted-foreground">{t('description')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link href="/vpn/conflicts">
              {t('conflicts')}
              {openConflicts ? ` (${openConflicts})` : ''}
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/vpn/pools">{t('pools')}</Link>
          </Button>
          {can(actor, 'vpn.write') ? (
            <Button asChild>
              <Link href="/vpn/tunnels/new">{t('newTunnel')}</Link>
            </Button>
          ) : null}
        </div>
      </header>

      <form className="flex flex-wrap items-end gap-3" method="get">
        <label className="flex flex-col gap-1 text-sm">
          {t('filter.status')}
          <NativeSelect name="status" defaultValue={query.status ?? ''}>
            <NativeSelectOption value="">{t('filter.all')}</NativeSelectOption>
            {VPN_TUNNEL_STATUSES.map((s) => (
              <NativeSelectOption key={s} value={s}>
                {t(`status.${s}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('filter.q')}
          <Input name="q" defaultValue={query.q ?? ''} maxLength={100} />
        </label>
        <Button type="submit" variant="secondary">
          {t('filter.apply')}
        </Button>
      </form>

      <TunnelTable tunnels={page.items} />
      {next ? (
        <Button asChild variant="outline" className="self-start">
          <Link href={next}>{t('more')}</Link>
        </Button>
      ) : null}
    </section>
  );
}
