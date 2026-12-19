'use client';

import { useTranslations } from 'next-intl';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import type { ProblemDetails } from '@/server/contracts/problem';

/** Fehlermeldung einer Server Action (Text über den Fehlercode, Feldfehler als Liste). */
export function ProblemMessage({ problem }: { problem: ProblemDetails }) {
  const t = useTranslations('errors');
  const title = t.has(problem.code) ? t(problem.code) : problem.title;
  return (
    <Alert variant="destructive" role="alert">
      <AlertTitle>{title}</AlertTitle>
      {problem.detail || problem.errors?.length ? (
        <AlertDescription>
          {problem.detail && problem.detail !== problem.code ? <p>{problem.detail}</p> : null}
          {problem.errors?.length ? (
            <ul className="list-disc pl-4">
              {problem.errors.map((e) => (
                <li key={`${e.path}-${e.code}`}>
                  <code>{e.path || '–'}</code>: {e.code}
                </li>
              ))}
            </ul>
          ) : null}
        </AlertDescription>
      ) : null}
    </Alert>
  );
}
