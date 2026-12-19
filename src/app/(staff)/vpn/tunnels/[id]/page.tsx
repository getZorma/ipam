import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { RowActionButton } from '@/components/ipam/vpn/row-action-button';
import { TunnelDetails } from '@/components/ipam/vpn/tunnel-details';
import { TunnelForm } from '@/components/ipam/vpn/tunnel-form';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { idSchema } from '@/server/contracts/common';
import { NotFoundError } from '@/server/errors';
import { vpnService } from '@/server/services';
import { deleteTunnelAction, updateTunnelAction } from '../../actions';
import { loadPoolOptions, loadSiteOptions } from '../../_data';

export const metadata = { title: 'VPN-Tunnel' };

export default async function TunnelPage(props: PageProps<'/vpn/tunnels/[id]'>) {
  const actor = await requireStaffPage();
  if (!can(actor, 'vpn.read')) notFound();
  const id = idSchema.safeParse((await props.params).id);
  if (!id.success) notFound();
  const tunnel = await vpnService.getTunnel(actor, id.data).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  const t = await getTranslations('vpn');
  const tc = await getTranslations('common');
  const canWrite =
    can(actor, 'vpn.write', { siteId: tunnel.siteA.id }) &&
    can(actor, 'vpn.write', { siteId: tunnel.siteB.id });
  const [sites, pools] = canWrite
    ? await Promise.all([
        loadSiteOptions(actor).catch(() => [tunnel.siteA, tunnel.siteB]),
        loadPoolOptions(actor),
      ])
    : [[], []];

  return (
    <section className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{tunnel.name}</h1>
          <p className="text-sm text-muted-foreground">
            {tunnel.siteA.code} ↔ {tunnel.siteB.code} ·{' '}
            {t('tunnel.conflictCount', { count: tunnel.conflictCount })}
          </p>
        </div>
        {canWrite && tunnel.status === 'decommissioned' ? (
          <RowActionButton
            action={deleteTunnelAction}
            input={{ id: tunnel.id, version: tunnel.version }}
            label={tc('actions.delete')}
            confirm={t('tunnel.deleteHint')}
            successMessage={t('tunnel.deleted')}
            redirectTo="/vpn"
            variant="destructive"
          />
        ) : null}
      </header>
      <TunnelDetails tunnel={tunnel} />
      {canWrite ? (
        <Card>
          <CardHeader>
            <CardTitle>{tc('actions.edit')}</CardTitle>
          </CardHeader>
          <CardContent>
            <TunnelForm
              key={tunnel.version}
              tunnel={tunnel}
              sites={sites}
              pools={pools}
              updateAction={updateTunnelAction}
            />
          </CardContent>
        </Card>
      ) : null}
    </section>
  );
}
