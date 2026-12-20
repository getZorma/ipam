import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { SearchResults } from '@/components/ipam/search/search-results';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { requireStaffPage } from '@/server/authz/actor';
import { searchQuerySchema } from '@/server/contracts/search';
import { searchService } from '@/server/services';

export const metadata = { title: 'Suche' };

export default async function SearchPage(props: PageProps<'/search'>) {
  const actor = await requireStaffPage();
  const t = await getTranslations('search');
  const raw = (await props.searchParams).q;
  const q = typeof raw === 'string' ? raw.trim() : '';
  const parsed = searchQuerySchema.safeParse({ q, limit: 100 });
  const result = parsed.success ? await searchService.search(actor, parsed.data) : null;

  return (
    <section className="flex flex-col gap-4">
      <PageHeader title={t('title')} description={t('description')} />
      <form role="search" method="get" className="flex max-w-xl gap-2">
        <Input
          name="q"
          type="search"
          defaultValue={q}
          maxLength={200}
          aria-label={t('label')}
          placeholder={t('placeholder')}
          autoFocus={!q}
        />
        <Button type="submit">{t('submit')}</Button>
      </form>

      {result ? (
        <>
          <p className="text-sm text-muted-foreground" data-testid="search-summary">
            {t('classification.label')}: {t(`classification.${result.classification}`)} ·{' '}
            {t('hits', { count: result.hits.length })}
          </p>
          {result.hits.length === 0 ? (
            <EmptyState title={t('noHits', { q: result.query })} />
          ) : (
            <SearchResults hits={result.hits} />
          )}
          {result.truncated ? (
            <p className="text-sm text-muted-foreground">{t('truncated')}</p>
          ) : null}
        </>
      ) : (
        <EmptyState title={t('hint')} />
      )}
    </section>
  );
}
