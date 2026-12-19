import { Plus } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { ListFilter } from '@/components/ipam/site/list-filter';
import { PageNav } from '@/components/ipam/site/page-nav';
import { VlanFormDialog } from '@/components/ipam/vlan/vlan-form-dialog';
import { VlansTable } from '@/components/ipam/vlan/vlans-table';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { siteService } from '@/server/services/site';
import { vlanService } from '@/server/services/vlan';
import { createVlanAction, deleteVlanAction, restoreVlanAction, updateVlanAction } from './actions';

export async function generateMetadata() {
  const t = await getTranslations('vlans');
  return { title: t('title') };
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function VlansPage({ searchParams }: PageProps<'/vlans'>) {
  const actor = await requireStaffPage();
  const t = await getTranslations('vlans');
  const params = await searchParams;
  const q = first(params.q)?.trim() || undefined;
  const cursor = first(params.cursor);
  const siteParam = Number(first(params.site));
  const siteId = Number.isSafeInteger(siteParam) && siteParam > 0 ? siteParam : undefined;
  const canWrite = can(actor, 'vlan.write');
  const includeDeleted = canWrite && first(params.deleted) === '1';

  const [page, sites] = await Promise.all([
    vlanService.list(actor, { q, cursor, siteId, includeDeleted, limit: 50 }),
    siteService.listAll(actor),
  ]);

  const href = (extra: Record<string, string | undefined>) => {
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    if (siteId) query.set('site', String(siteId));
    if (includeDeleted) query.set('deleted', '1');
    for (const [key, value] of Object.entries(extra)) if (value) query.set(key, value);
    const qs = query.toString();
    return qs ? `/vlans?${qs}` : '/vlans';
  };

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </div>
        {canWrite ? (
          <VlanFormDialog
            sites={sites}
            siteId={siteId}
            action={createVlanAction}
            trigger={
              <Button>
                <Plus aria-hidden />
                {t('actions.create')}
              </Button>
            }
          />
        ) : null}
      </header>

      <ListFilter
        action="/vlans"
        q={q}
        searchLabel={t('list.search')}
        submitLabel={t('list.search')}
        extra={
          <>
            <NativeSelect
              name="site"
              defaultValue={siteId ? String(siteId) : ''}
              aria-label={t('columns.site')}
            >
              <NativeSelectOption value="">{t('list.allSites')}</NativeSelectOption>
              {sites.map((site) => (
                <NativeSelectOption key={site.id} value={String(site.id)}>
                  {site.code} – {site.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {canWrite ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="deleted" value="1" defaultChecked={includeDeleted} />
                {t('list.showDeleted')}
              </label>
            ) : null}
          </>
        }
      />

      <VlansTable
        vlans={page.items}
        sites={sites}
        emptyText={q || siteId ? t('list.emptyFiltered') : t('list.empty')}
        actions={
          canWrite
            ? { update: updateVlanAction, remove: deleteVlanAction, restore: restoreVlanAction }
            : undefined
        }
      />
      <PageNav
        firstHref={cursor ? href({}) : null}
        nextHref={page.nextCursor ? href({ cursor: page.nextCursor }) : null}
        labels={{ first: t('list.first'), next: t('list.next') }}
      />
    </section>
  );
}
