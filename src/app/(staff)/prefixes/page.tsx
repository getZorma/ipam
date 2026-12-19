import { getTranslations } from 'next-intl/server';
import { ErrorState, MockNotice } from '@/components/common/states';
import { PageHeader } from '@/components/common/page-header';
import { PrefixFilter } from '@/components/ipam/prefix/prefix-filter';
import { PrefixTree } from '@/components/ipam/prefix/prefix-tree';
import { RootToolbar } from '@/components/ipam/prefix/root-toolbar';
import type { PrefixStaffDto } from '@/server/contracts/prefixes';
import type { SiteRef } from '@/server/contracts/sites';
import { requireStaffPage } from '@/server/authz/actor';
import { ForbiddenError } from '@/server/errors';
import { siteService } from '@/server/services';
import { mockSites } from '@/server/mocks/fixtures';
import { createContainerAction, loadChildrenAction } from './actions';
import { forbiddenProblem, loadChildren, mockTracker } from './_lib/data';
import { prefixCapabilities } from './_lib/capabilities';

export async function generateMetadata() {
  const t = await getTranslations('prefixes');
  return { title: t('title') };
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * Prefix-Baum: oberste Ebene serverseitig, Kinder beim Aufklappen per Server Action. Daten nur
 * über die Services; die Rechteprüfung liegt dort, die Knöpfe richten sich zusätzlich nach `can()`.
 */
export default async function PrefixesPage({ searchParams }: PageProps<'/prefixes'>) {
  const [actor, t, query] = await Promise.all([
    requireStaffPage(),
    getTranslations('prefixes'),
    searchParams,
  ]);
  const familyParam = Number(first(query.family));
  const family = familyParam === 4 || familyParam === 6 ? familyParam : undefined;
  const siteParam = Number(first(query.site));
  const siteId = Number.isInteger(siteParam) && siteParam > 0 ? siteParam : undefined;

  const tracker = mockTracker();
  let data: { roots: PrefixStaffDto[]; sites: SiteRef[] } | null = null;
  try {
    const [roots, sites] = await Promise.all([
      loadChildren(actor, null, { family, siteId }, tracker.mark),
      tracker.wrap(
        () => siteService.listAll(actor),
        () => mockSites.map(({ id, code, name }) => ({ id, code, name })),
      ),
    ]);
    data = { roots, sites };
  } catch (error) {
    if (!(error instanceof ForbiddenError)) throw error;
  }

  if (!data) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title={t('title')} />
        <ErrorState error={forbiddenProblem} />
      </div>
    );
  }

  const { roots, sites } = data;
  const capabilities = prefixCapabilities(actor);
  const toolbar = (
    <RootToolbar
      capabilities={capabilities}
      sites={sites}
      createContainer={createContainerAction}
    />
  );
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('title')} description={t('description')} actions={toolbar} />
      {tracker.used ? <MockNotice /> : null}
      <PrefixFilter sites={sites} />
      <PrefixTree
        key={`${family ?? ''}-${siteId ?? ''}`}
        roots={roots}
        loadChildren={loadChildrenAction}
        family={family}
        siteId={siteId}
        filtered={family !== undefined || siteId !== undefined}
        emptyAction={
          <RootToolbar
            primaryOnly
            capabilities={capabilities}
            sites={sites}
            createContainer={createContainerAction}
          />
        }
      />
    </div>
  );
}
