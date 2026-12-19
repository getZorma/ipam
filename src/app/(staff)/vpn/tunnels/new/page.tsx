import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { TunnelForm } from '@/components/ipam/vpn/tunnel-form';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { idSchema } from '@/server/contracts/common';
import { createTunnelAction } from '../../actions';
import { loadPoolOptions, loadSiteOptions } from '../../_data';

export const metadata = { title: 'Neuer VPN-Tunnel' };

export default async function NewTunnelPage(props: PageProps<'/vpn/tunnels/new'>) {
  const actor = await requireStaffPage();
  if (!can(actor, 'vpn.write')) notFound();
  const t = await getTranslations('vpn');
  const { site } = await props.searchParams;
  const defaultSiteAId = idSchema.safeParse(site);
  const [sites, pools] = await Promise.all([loadSiteOptions(actor), loadPoolOptions(actor)]);
  return (
    <section className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">{t('newTunnel')}</h1>
      <TunnelForm
        sites={sites}
        pools={pools}
        createAction={createTunnelAction}
        defaultSiteAId={defaultSiteAId.success ? defaultSiteAId.data : undefined}
      />
    </section>
  );
}
