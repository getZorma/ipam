import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { PoolForm } from '@/components/ipam/vpn/pool-form';
import { PoolTable } from '@/components/ipam/vpn/pool-table';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { vpnService } from '@/server/services';
import { createPoolAction, deletePoolAction, setDefaultPoolAction } from '../actions';

export const metadata = { title: 'VPN – Transfernetz-Pools' };

export default async function VpnPoolsPage() {
  const actor = await requireStaffPage();
  if (!can(actor, 'vpn.read')) notFound();
  const t = await getTranslations('vpn.pool');
  const tv = await getTranslations('vpn');
  const pools = await vpnService.listPools(actor);
  // Pools sind standortlos: Schreiben nur mit globalem Scope.
  const canWrite = can(actor, 'vpn.write', { siteId: null });

  return (
    <section className="flex flex-col gap-4">
      <PageHeader
        title={t('title')}
        description={t('description')}
        breadcrumbs={[{ label: tv('title'), href: '/vpn' }, { label: t('title') }]}
      />
      <PoolTable
        pools={pools}
        actions={
          canWrite ? { remove: deletePoolAction, setDefault: setDefaultPoolAction } : undefined
        }
      />
      {canWrite ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('new')}</CardTitle>
          </CardHeader>
          <CardContent>
            <PoolForm createAction={createPoolAction} />
          </CardContent>
        </Card>
      ) : null}
    </section>
  );
}
