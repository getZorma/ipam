import { Construction } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';

/**
 * Platzhalterseite aus AP-00. Das genannte Arbeitspaket ersetzt die jeweilige `page.tsx`.
 */
export async function PlaceholderPage({ title, owner }: { title: string; owner: string }) {
  const t = await getTranslations('common.placeholder');
  return (
    <section className="flex flex-col gap-4" data-testid="placeholder-page" data-owner={owner}>
      <PageHeader title={title} />
      <div className="flex items-start gap-3 rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
        <Construction className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div>
          <p className="font-medium text-foreground">{t('title')}</p>
          <p>{t('description', { owner })}</p>
        </div>
      </div>
    </section>
  );
}
