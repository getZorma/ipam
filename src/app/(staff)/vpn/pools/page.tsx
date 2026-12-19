import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { PoolForm } from '@/components/ipam/vpn/pool-form';
import { PoolTable } from '@/components/ipam/vpn/pool-table';
import { RowActionButton } from '@/components/ipam/vpn/row-action-button';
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
  const tc = await getTranslations('common');
  const pools = await vpnService.listPools(actor);
  // Pools sind standortlos: Schreiben nur mit globalem Scope.
  const canWrite = can(actor, 'vpn.write', { siteId: null });

  return (
    <section className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">{t('description')}</p>
      </header>
      <PoolTable
        pools={pools}
        actions={
          canWrite
            ? (pool) => (
                <>
                  {!pool.isDefault ? (
                    <RowActionButton
                      action={setDefaultPoolAction}
                      input={{ id: pool.id }}
                      label={t('isDefault')}
                      successMessage={t('isDefault')}
                    />
                  ) : null}
                  <RowActionButton
                    action={deletePoolAction}
                    input={{ id: pool.id }}
                    label={tc('actions.delete')}
                    confirm={`${tc('actions.delete')}: ${pool.name}?`}
                    successMessage={t('deleted')}
                    variant="destructive"
                  />
                </>
              )
            : undefined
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
