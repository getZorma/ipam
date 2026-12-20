'use client';

import type { JournalEvent } from '@zorma-ipam/updater-contract/schemas';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

type StepKey = Parameters<ReturnType<typeof useTranslations<'system.updates.steps'>>>[0];
type StepState = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';

/** Schrittzustände aus dem Journal ableiten (Reihenfolge = erstes Auftreten). */
export function reduceSteps(events: readonly JournalEvent[]): [string, StepState][] {
  const steps = new Map<string, StepState>();
  for (const event of events) {
    switch (event.type) {
      case 'step.started':
        steps.set(event.step, 'running');
        break;
      case 'step.succeeded':
        steps.set(event.step, 'succeeded');
        break;
      case 'step.skipped':
        steps.set(event.step, 'skipped');
        break;
      case 'step.failed':
        steps.set(event.step, 'failed');
        break;
    }
  }
  return [...steps];
}

const STATE_VARIANT = {
  pending: 'outline',
  running: 'default',
  succeeded: 'secondary',
  failed: 'destructive',
  skipped: 'outline',
} as const;

/**
 * Live-Fortschritt eines Jobs über SSE. `EventSource` verbindet sich nach einem Abbruch selbst
 * mit `Last-Event-ID` neu (die App wechselt während des Rolling Updates) – Ereignisse werden über
 * `seq` dedupliziert, sodass nichts doppelt erscheint. Nach Ende: „Seite neu laden“.
 */
export function JobProgress({
  jobId,
  onDone,
  streamBase = '/api/admin/system/updates/jobs',
}: {
  jobId: string;
  onDone?: () => void;
  streamBase?: string;
}) {
  const t = useTranslations('system.updates');
  const [events, setEvents] = useState<JournalEvent[]>([]);
  const [state, setState] = useState<'connecting' | 'open' | 'reconnecting' | 'done'>('connecting');
  // Beim Wechsel der Job-ID wird die Komponente über `key` neu aufgebaut.
  const seen = useRef(new Set<number>());
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  });

  useEffect(() => {
    const source = new EventSource(`${streamBase}/${encodeURIComponent(jobId)}/stream`);
    source.onopen = () => setState('open');
    source.onerror = () => setState((current) => (current === 'done' ? current : 'reconnecting'));
    source.addEventListener('journal', (message) => {
      const event = JSON.parse((message as MessageEvent<string>).data) as JournalEvent;
      if (seen.current.has(event.seq)) return;
      seen.current.add(event.seq);
      setEvents((previous) => [...previous, event].sort((a, b) => a.seq - b.seq));
    });
    source.addEventListener('done', () => {
      setState('done');
      source.close();
      onDoneRef.current?.();
    });
    return () => source.close();
  }, [jobId, streamBase]);

  const steps = reduceSteps(events);
  const logs = events.filter((e) => e.type === 'log');
  const connection =
    state === 'connecting'
      ? t('progress.connecting')
      : state === 'reconnecting'
        ? t('progress.reconnecting')
        : null;

  return (
    <section
      aria-labelledby="job-progress-title"
      className="flex flex-col gap-3"
      data-testid="job-progress"
    >
      <h2 id="job-progress-title" className="text-lg font-semibold">
        {t('progress.title')}{' '}
        <span className="font-mono text-sm font-normal text-muted-foreground">
          {t('progress.job', { id: jobId })}
        </span>
      </h2>
      {connection ? (
        <p role="status" className="text-sm text-muted-foreground">
          {connection}
        </p>
      ) : null}
      <ol className="flex flex-col gap-1.5" aria-label={t('progress.title')}>
        {steps.map(([step, status]) => (
          <li key={step} className="flex items-center gap-2 text-sm">
            <Badge variant={STATE_VARIANT[status]}>{t(`progress.step.${status}`)}</Badge>
            <span>{t(`steps.${step as StepKey}`)}</span>
          </li>
        ))}
      </ol>
      {logs.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-sm">{t('progress.log')}</summary>
          <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">
            {logs.map((e) => (e.type === 'log' ? `[${e.level}] ${e.message}` : '')).join('\n')}
          </pre>
        </details>
      ) : null}
      {state === 'done' ? (
        <div className="flex flex-col items-start gap-2" role="status">
          <p className="text-sm">
            {t('progress.done')} {t('progress.reloadHint')}
          </p>
          <Button onClick={() => window.location.reload()}>{t('progress.reload')}</Button>
        </div>
      ) : null}
    </section>
  );
}
