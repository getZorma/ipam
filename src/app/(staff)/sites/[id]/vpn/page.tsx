import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { TunnelTable } from '@/components/ipam/vpn/tunnel-table';
import { Button } from '@/components/ui/button';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { idSchema } from '@/server/contracts/common';
import { NotFoundError } from '@/server/errors';
import { vpnService } from '@/server/services';

export const metadata = { title: 'Standort – VPN' };

/** Reiter „VPN“ der Standortseite (AP-13 verlinkt hierher). */
export default async function SiteVpnPage(props: PageProps<'/sites/[id]/vpn'>) {
  const actor = await requireStaffPage();
  if (!can(actor, 'vpn.read')) notFound();
  const id = idSchema.safeParse((await props.params).id);
  if (!id.success) notFound();
  const tunnels = await vpnService.listForSite(actor, id.data).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  const t = await getTranslations('vpn');
  const site =
    tunnels.flatMap((x) => [x.siteA, x.siteB]).find((s) => s.id === id.data)?.code ?? `#${id.data}`;
  return (
    <section className="flex flex-col gap-4">
      <PageHeader
        title={t('siteTitle', { site })}
        breadcrumbs={[{ label: t('title'), href: '/vpn' }, { label: site }]}
        actions={
          can(actor, 'vpn.write', { siteId: id.data }) ? (
            <Button asChild>
              <Link href={`/vpn/tunnels/new?site=${id.data}`}>{t('newTunnel')}</Link>
            </Button>
          ) : undefined
        }
      />
      <TunnelTable tunnels={tunnels} />
    </section>
  );
}
