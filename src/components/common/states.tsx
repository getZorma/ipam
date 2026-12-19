'use client';

import { AlertTriangle, Inbox, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import type { ProblemDetails } from '@/server/contracts/problem';
import { useProblemMessage } from './problem-message';

/** Leerzustand: Symbol, Titel, Hinweis und optional die nächste sinnvolle Aktion. */
export function EmptyState({
  title,
  description,
  icon,
  action,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const t = useTranslations('common.states');
  return (
    <Empty className={cn('border border-dashed py-10', className)} data-testid="empty-state">
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon ?? <Inbox aria-hidden />}</EmptyMedia>
        <EmptyTitle>{title ?? t('empty')}</EmptyTitle>
        {description ? <EmptyDescription>{description}</EmptyDescription> : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}

/**
 * Fehlerzustand: übersetzt den Fehlercode (`errors.json`), nennt die Referenz (Request-ID) und
 * bietet „Erneut versuchen“. Ohne `error` ein allgemeiner Text.
 */
export function ErrorState({
  error,
  title,
  onRetry,
  className,
}: {
  error?: ProblemDetails | null;
  title?: ReactNode;
  onRetry?: () => void;
  className?: string;
}) {
  const t = useTranslations('common');
  const message = useProblemMessage();
  return (
    <Alert variant="destructive" className={className} data-testid="error-state">
      <AlertTriangle aria-hidden />
      <AlertTitle>{title ?? t('feedback.errorTitle')}</AlertTitle>
      <AlertDescription>
        <p>{error ? message(error) : t('states.error')}</p>
        {error?.instance ? (
          <p className="ip-text mt-1 text-xs opacity-80">
            {t('feedback.reference', { id: error.instance })}
          </p>
        ) : null}
        {onRetry ? (
          <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
            <RefreshCw data-icon="inline-start" aria-hidden />
            {t('actions.retry')}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

/** Ladezustand mit Skeleton-Zeilen (für `loading.tsx` und Nachladen). */
export function LoadingState({
  rows = 5,
  label,
  className,
}: {
  rows?: number;
  label?: string;
  className?: string;
}) {
  const t = useTranslations('common.states');
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={cn('flex flex-col gap-2', className)}
      data-testid="loading-state"
    >
      <span className="sr-only">{label ?? t('loading')}</span>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-8 w-full" style={{ opacity: 1 - index * 0.12 }} />
      ))}
    </div>
  );
}

/** Kleiner Spinner mit Text, z. B. für „Lädt weitere …“. */
export function InlineSpinner({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-muted-foreground" role="status">
      <Spinner aria-hidden />
      {label}
    </span>
  );
}

/** Hinweis, dass die Seite Mock-Daten zeigt (`withMockFallback`, docs/ARBEITSPAKETE.md §0.5). */
export function MockNotice({ className }: { className?: string }) {
  const t = useTranslations('common');
  return (
    <Alert
      role="status"
      className={cn('border-warning/40 bg-warning/10', className)}
      data-testid="mock-notice"
    >
      <AlertTriangle aria-hidden />
      <AlertDescription>{t('mockBanner')}</AlertDescription>
    </Alert>
  );
}
