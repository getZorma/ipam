'use client';

import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { FieldIssue, ProblemDetails } from '@/server/contracts/problem';

type Has = { has: (key: string) => boolean };
type Translate = ((key: string, values?: Record<string, string | number>) => string) & Has;

/**
 * Benutzertext zu einem Problem: übersetzt über den Fehlercode (`errors.json`); ohne Übersetzung
 * der `detail`- bzw. `title`-Text des Servers.
 */
export function problemMessage(t: Translate, problem: ProblemDetails): string {
  if (t.has(problem.code)) return t(problem.code);
  return problem.detail ?? problem.title;
}

/**
 * Text zu einer Feldmeldung. Server und Client verwenden dieselbe Konvention: Bei eigenen
 * Zod-Meldungen (`custom`) ist die Meldung der Code (`invalid_cidr`), sonst der Zod-Code
 * (`too_small`). Der Schlüssel wird in `common.validation` gesucht.
 */
export function fieldMessage(
  tv: Translate,
  issue: Pick<FieldIssue, 'code' | 'message'> | { type?: string; message?: string },
  values?: Record<string, string | number>,
): string {
  const code = 'code' in issue ? issue.code : (issue.type ?? '');
  const message = issue.message ?? '';
  for (const key of [code === 'custom' ? message : code, message]) {
    if (key && tv.has(key)) return tv(key, values);
  }
  return message || tv('invalid_type');
}

/** Hook: Fehlertext zu einem `ProblemDetails`. */
export function useProblemMessage(): (problem: ProblemDetails) => string {
  const t = useTranslations('errors') as unknown as Translate;
  return useCallback((problem) => problemMessage(t, problem), [t]);
}

/** Hook: Text zu einer Feldmeldung (react-hook-form `FieldError` oder `FieldIssue`). */
export function useFieldMessage(): (
  issue: Pick<FieldIssue, 'code' | 'message'> | { type?: string; message?: string },
  values?: Record<string, string | number>,
) => string {
  const tv = useTranslations('common.validation') as unknown as Translate;
  return useCallback((issue, values) => fieldMessage(tv, issue, values), [tv]);
}
