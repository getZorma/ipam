import { Plus } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { LinkTabs } from '@/components/ipam/site/link-tabs';
import { SiteNetworksTable } from '@/components/ipam/site/site-networks-table';
import { SiteOverview } from '@/components/ipam/site/site-overview';
import { SiteRowActions } from '@/components/ipam/site/site-row-actions';
import { VlanFormDialog } from '@/components/ipam/vlan/vlan-form-dialog';
import { VlansTable } from '@/components/ipam/vlan/vlans-table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { requireStaffPage } from '@/server/authz/actor';
import type { StaffActor } from '@/server/authz/types';
import { can } from '@/server/authz/can';
import { ForbiddenError, NotFoundError } from '@/server/errors';
import { withMockFallback } from '@/server/mocks/fallback';
import { mockPrefixes } from '@/server/mocks/fixtures';
import { prefixService } from '@/server/services/prefix';
import { siteService } from '@/server/services/site';
import { vlanService } from '@/server/services/vlan';
import {
  createVlanAction,
  deleteVlanAction,
  restoreVlanAction,
  updateVlanAction,
} from '../../vlans/actions';
import { deleteSiteAction, restoreSiteAction, updateSiteAction } from '../actions';

const TABS = ['overview', 'networks', 'vlans', 'vpn'] as const;
type Tab = (typeof TABS)[number];
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function SitePage({ params, searchParams }: PageProps<'/sites/[id]'>) {
  const actor = await requireStaffPage();
  const t = await getTranslations('sites');
  const { id: rawId } = await params;
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();

  let site;
  try {
    site = await siteService.get(actor, id);
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ForbiddenError) notFound();
    throw error;
  }

  const query = await searchParams;
  const requested = first(query.tab);
  const tab: Tab = (TABS as readonly string[]).includes(requested ?? '')
    ? (requested as Tab)
    : 'overview';
  const canWrite = can(actor, 'site.write', { siteId: site.id });
  const canVlan = can(actor, 'vlan.write', { siteId: site.id });
  const canVpn = can(actor, 'vpn.read');

  const tabs = TABS.filter((id) => id !== 'vpn' || canVpn).map((tabId) => ({
    id: tabId,
    label: t(`tabs.${tabId}`),
    href: tabId === 'vpn' ? `/sites/${site.id}/vpn` : `/sites/${site.id}?tab=${tabId}`,
  }));

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm">
            <Link
              href="/sites"
              className="text-muted-foreground underline-offset-4 hover:underline"
            >
              {t('title')}
            </Link>
          </p>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <span className="font-mono">{site.code}</span>
            <span>{site.name}</span>
            {site.deletedAt ? <Badge variant="secondary">{t('deletedBadge')}</Badge> : null}
          </h1>
        </div>
        {canWrite ? (
          <SiteRowActions
            site={site}
            redirectAfterDelete="/sites"
            actions={{
              update: updateSiteAction,
              remove: deleteSiteAction,
              restore: restoreSiteAction,
            }}
          />
        ) : null}
      </header>

      <LinkTabs tabs={tabs} active={tab} label={t('title')} />

      {tab === 'overview' ? <SiteOverview site={site} /> : null}

      {tab === 'networks' ? <NetworksTab actor={actor} siteId={site.id} /> : null}

      {tab === 'vlans' ? (
        <VlansTab
          siteId={site.id}
          siteRef={{ id: site.id, code: site.code, name: site.name }}
          canWrite={canVlan && !site.deletedAt}
          actor={actor}
          includeDeleted={canVlan}
        />
      ) : null}

      {tab === 'vpn' && canVpn ? (
        <div className="rounded-lg border p-6 text-sm">
          <p className="mb-3 text-muted-foreground">{t('vpn.description')}</p>
          <Button asChild variant="outline">
            <Link href={`/sites/${site.id}/vpn`}>{t('vpn.open')}</Link>
          </Button>
        </div>
      ) : null}
    </section>
  );
}

async function NetworksTab({ actor, siteId }: { actor: StaffActor; siteId: number }) {
  const t = await getTranslations('sites.networks');
  // Prefixe gehören AP-07; bis dahin liefern die Mocks (IPAM_UI_MOCKS=1) Beispieldaten.
  const page = await withMockFallback(
    () => prefixService.list(actor, { siteId, limit: 200 }),
    () => ({ items: mockPrefixes.filter((p) => p.site?.id === siteId), nextCursor: null }),
  );
  return (
    <div className="grid gap-3">
      <SiteNetworksTable prefixes={page.items} />
      <p className="text-sm">
        <Link href="/prefixes" className="underline underline-offset-4">
          {t('all')}
        </Link>
      </p>
    </div>
  );
}

async function VlansTab({
  siteId,
  siteRef,
  canWrite,
  actor,
  includeDeleted,
}: {
  siteId: number;
  siteRef: { id: number; code: string; name: string };
  canWrite: boolean;
  actor: StaffActor;
  includeDeleted: boolean;
}) {
  const t = await getTranslations('vlans');
  const tSite = await getTranslations('sites');
  const page = await vlanService.list(actor, { siteId, includeDeleted, limit: 200 });
  return (
    <div className="grid gap-3">
      {canWrite ? (
        <div className="flex justify-end">
          <VlanFormDialog
            sites={[siteRef]}
            siteId={siteId}
            action={createVlanAction}
            trigger={
              <Button size="sm">
                <Plus aria-hidden />
                {t('actions.create')}
              </Button>
            }
          />
        </div>
      ) : null}
      <VlansTable
        vlans={page.items}
        sites={[siteRef]}
        showSite={false}
        emptyText={tSite('vlans.empty')}
        actions={
          canWrite
            ? { update: updateVlanAction, remove: deleteVlanAction, restore: restoreVlanAction }
            : undefined
        }
      />
    </div>
  );
}
