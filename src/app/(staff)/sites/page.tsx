import { Plus } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { SiteFormDialog } from '@/components/ipam/site/site-form-dialog';
import { ListFilter } from '@/components/ipam/site/list-filter';
import { PageNav } from '@/components/ipam/site/page-nav';
import { SitesTable } from '@/components/ipam/site/sites-table';
import { Button } from '@/components/ui/button';
import { requireStaffPage } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { siteService } from '@/server/services/site';
import { createSiteAction, deleteSiteAction, restoreSiteAction, updateSiteAction } from './actions';

export async function generateMetadata() {
  const t = await getTranslations('sites');
  return { title: t('title') };
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function SitesPage({ searchParams }: PageProps<'/sites'>) {
  const actor = await requireStaffPage();
  const t = await getTranslations('sites');
  const params = await searchParams;
  const q = first(params.q)?.trim() || undefined;
  const cursor = first(params.cursor);
  const canWrite = can(actor, 'site.write', { siteId: null });
  const includeDeleted = canWrite && first(params.deleted) === '1';

  const page = await siteService.list(actor, { q, cursor, includeDeleted, limit: 50 });

  const href = (extra: Record<string, string | undefined>) => {
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    if (includeDeleted) query.set('deleted', '1');
    for (const [key, value] of Object.entries(extra)) if (value) query.set(key, value);
    const qs = query.toString();
    return qs ? `/sites?${qs}` : '/sites';
  };

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </div>
        {canWrite ? (
          <SiteFormDialog
            action={createSiteAction}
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
        action="/sites"
        q={q}
        searchLabel={t('list.search')}
        submitLabel={t('list.search')}
        extra={
          canWrite ? (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="deleted" value="1" defaultChecked={includeDeleted} />
              {t('list.showDeleted')}
            </label>
          ) : null
        }
      />

      <SitesTable
        sites={page.items}
        emptyText={q ? t('list.emptyFiltered') : t('list.empty')}
        actions={
          canWrite
            ? { update: updateSiteAction, remove: deleteSiteAction, restore: restoreSiteAction }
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
