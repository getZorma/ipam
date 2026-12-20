import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { IpText } from '@/components/common/ip-text';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, MockNotice } from '@/components/common/states';
import { ContainerToolbar } from '@/components/ipam/prefix/container-toolbar';
import { FreeBlocks } from '@/components/ipam/prefix/free-blocks';
import { KindBadge, StatusBadge } from '@/components/ipam/prefix/prefix-meta';
import { PrefixChildrenTable } from '@/components/ipam/prefix/prefix-children-table';
import { PrefixUsage } from '@/components/ipam/prefix/prefix-usage';
import { RootToolbar } from '@/components/ipam/prefix/root-toolbar';
import { Badge } from '@/components/ui/badge';
import { requireStaffPage } from '@/server/authz/actor';
import type { FreeBlockDto, PrefixStaffDto, UsageDto } from '@/server/contracts/prefixes';
import type { SiteRef } from '@/server/contracts/sites';
import { ForbiddenError } from '@/server/errors';
import { mockSites } from '@/server/mocks/fixtures';
import { prefixService, siteService } from '@/server/services';
import {
  allocateAction,
  createContainerAction,
  loadChildrenAction,
  nextFreeAction,
  removeAction,
  splitAction,
  restoreAction,
} from '../actions';
import { prefixCapabilities } from '../_lib/capabilities';
import { forbiddenProblem, isCode, mockTracker } from '../_lib/data';
import { mockAncestors, mockChildren, mockFreeBlocks, mockPrefixes, mockUsage } from '../_mocks';

interface PageData {
  prefix: PrefixStaffDto;
  ancestors: PrefixStaffDto[];
  children: PrefixStaffDto[];
  usage: UsageDto;
  free: { blocks: FreeBlockDto[]; failed: boolean };
  sites: SiteRef[];
}

export async function generateMetadata({ params }: PageProps<'/prefixes/[id]'>) {
  const t = await getTranslations('prefixes.detail');
  const { id } = await params;
  return { title: t('title', { cidr: `#${id}` }) };
}

/**
 * Container-Seite: Kinder, freie Blöcke, Auslastung und die Aktionen „Nächstes freies Netz“,
 * „Aufteilen“, „Container anlegen“. Netze leitet sie auf die Adresspflege (AP-12) um.
 */
export default async function PrefixPage({ params }: PageProps<'/prefixes/[id]'>) {
  const [actor, t, { id: rawId }] = await Promise.all([
    requireStaffPage(),
    getTranslations('prefixes'),
    params,
  ]);
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) notFound();

  const tracker = mockTracker();
  let data: PageData | null = null;
  try {
    const prefix = await tracker.wrap<PrefixStaffDto>(
      () => prefixService.get(actor, id),
      () => {
        const found = mockPrefixes.find((p) => p.id === id);
        if (!found) notFound();
        return found;
      },
    );
    const [ancestors, children, usage, free, sites] = await Promise.all([
      tracker.wrap(
        () => prefixService.ancestors(actor, id),
        () => mockAncestors(id),
      ),
      tracker.wrap(
        () => prefixService.children(actor, id, { withUsage: true }),
        () => mockChildren(id),
      ),
      tracker.wrap(
        () => prefixService.usage(actor, id),
        () => mockUsage(prefix),
      ),
      tracker
        .wrap<FreeBlockDto[]>(
          () => prefixService.freeBlocks(actor, id),
          () => mockFreeBlocks(prefix.cidr),
        )
        .then(
          (blocks) => ({ blocks, failed: false }),
          () => ({ blocks: [] as FreeBlockDto[], failed: true }),
        ),
      tracker.wrap(
        () => siteService.listAll(actor),
        () => mockSites.map(({ id: siteId, code, name }) => ({ id: siteId, code, name })),
      ),
    ]);
    data = { prefix, ancestors, children, usage, free, sites };
  } catch (error) {
    if (isCode(error, 'not_found')) notFound();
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
  if (data.prefix.kind === 'network') redirect(`/networks/${data.prefix.id}`);
  const { prefix, ancestors, children, usage, free, sites } = data;

  const capabilities = prefixCapabilities(actor);
  const actions = {
    loadChildren: loadChildrenAction,
    createContainer: createContainerAction,
    nextFree: nextFreeAction,
    allocate: allocateAction,
    split: splitAction,
    remove: removeAction,
    restore: restoreAction,
  };
  const parent = ancestors.at(-1);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={<IpText>{prefix.cidr}</IpText>}
        description={prefix.name ?? prefix.description ?? undefined}
        breadcrumbLabel={t('detail.parent')}
        breadcrumbs={[
          { label: t('title'), href: '/prefixes' },
          ...ancestors.map((a) => ({
            label: <IpText>{a.cidr}</IpText>,
            href: `/prefixes/${a.id}`,
          })),
          { label: <IpText>{prefix.cidr}</IpText> },
        ]}
        meta={
          <>
            <KindBadge kind={prefix.kind} />
            <StatusBadge status={prefix.status} />
            {prefix.site ? <Badge variant="outline">{prefix.site.code}</Badge> : null}
            {prefix.effectiveCustomer ? (
              <Badge variant="secondary">{prefix.effectiveCustomer.label}</Badge>
            ) : null}
          </>
        }
        actions={
          <ContainerToolbar
            prefix={prefix}
            capabilities={capabilities}
            sites={sites}
            actions={actions}
          />
        }
      />
      {tracker.used ? <MockNotice /> : null}

      <section
        aria-label={t('detail.overview')}
        className="grid gap-x-8 gap-y-3 rounded-lg border bg-card p-4 text-sm sm:grid-cols-2 lg:grid-cols-4"
      >
        <Fact label={t('detail.usage')}>
          <PrefixUsage usage={usage} family={prefix.family} />
        </Fact>
        <Fact label={t('detail.parent')}>
          {parent ? (
            <Link
              href={`/prefixes/${parent.id}`}
              className="ip-text underline-offset-4 hover:underline"
            >
              {parent.cidr}
            </Link>
          ) : (
            t('detail.noParent')
          )}
        </Fact>
        <Fact label={t('columns.name')}>{prefix.name ?? '–'}</Fact>
        {prefix.internalNote ? (
          <Fact label={t('detail.internalNote')}>
            <span className="whitespace-pre-line">{prefix.internalNote}</span>
          </Fact>
        ) : null}
      </section>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="flex min-w-0 flex-col gap-2" aria-labelledby="children-heading">
          <h2 id="children-heading" className="text-sm font-semibold">
            {t('detail.children')}
          </h2>
          <PrefixChildrenTable
            rows={children}
            emptyAction={
              <RootToolbar
                primaryOnly
                capabilities={capabilities}
                sites={sites}
                createContainer={createContainerAction}
              />
            }
          />
        </section>
        <section className="flex min-w-0 flex-col gap-2" aria-labelledby="free-heading">
          <div>
            <h2 id="free-heading" className="text-sm font-semibold">
              {t('detail.freeBlocks')}
            </h2>
            <p className="text-xs text-muted-foreground">{t('detail.freeBlocksHint')}</p>
          </div>
          <FreeBlocks
            blocks={free.blocks}
            failed={free.failed}
            canCreateNetwork={capabilities.canCreateNetwork}
          />
        </section>
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
