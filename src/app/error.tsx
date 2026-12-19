'use client';

import { TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { Button } from '@/components/ui/button';

/** Fehlergrenze der App: zeigt die Referenz (digest) und bietet einen neuen Versuch. */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations('common');
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div
      role="alert"
      className="mx-auto flex min-h-[50svh] max-w-md flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <TriangleAlert className="size-8 text-destructive" aria-hidden />
      <h1 className="text-xl font-semibold">{t('errorPage.title')}</h1>
      <p className="text-sm text-muted-foreground">{t('errorPage.description')}</p>
      {error.digest ? (
        <p className="ip-text text-xs text-muted-foreground">
          {t('errorPage.reference', { id: error.digest })}
        </p>
      ) : null}
      <Button variant="outline" onClick={reset}>
        {t('actions.retry')}
      </Button>
    </div>
  );
}
