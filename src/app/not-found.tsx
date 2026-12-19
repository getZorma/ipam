import { SearchX } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export default async function NotFound() {
  const t = await getTranslations('common');
  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-3 p-6 text-center">
      <SearchX className="size-8 text-muted-foreground" aria-hidden />
      <p className="ip-text text-sm text-muted-foreground">404</p>
      <h1 className="text-xl font-semibold">{t('notFound.title')}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">{t('notFound.description')}</p>
      <Link href="/" className={cn(buttonVariants({ variant: 'outline' }), 'mt-2')}>
        {t('actions.home')}
      </Link>
    </div>
  );
}
