'use client';
/**
 * Kleine Formularhelfer der Konto-Seiten (AP-B3): Feldfehler aus `ProblemDetails` mit den
 * Texten aus `account.issues` (Passwort-Richtlinie, TOTP-Code …), sonst `common.validation`.
 */
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { useFieldMessage } from '@/components/common/problem-message';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ProblemDetails } from '@/server/contracts/problem';

/** Fehlertext je Feldpfad (`password`, `currentPassword`, `code` …). */
export function useIssueText() {
  // Feldcodes kommen vom Server – dynamischer Schlüssel, daher ohne Typprüfung (`has()` sichert ab).
  const t = useTranslations('account.issues') as unknown as {
    (key: string): string;
    has: (key: string) => boolean;
  };
  const fallback = useFieldMessage();
  return useCallback(
    (problem: ProblemDetails | null, path: string): string | null => {
      const issue = problem?.errors?.find((e) => e.path === path || e.path.startsWith(`${path}.`));
      if (!issue) return null;
      return t.has(issue.code) ? t(issue.code) : fallback(issue);
    },
    [t, fallback],
  );
}

export function TextField({
  id,
  label,
  error,
  hint,
  ...props
}: React.ComponentProps<typeof Input> & {
  id: string;
  label: React.ReactNode;
  error?: string | null;
  hint?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        aria-invalid={!!error || undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        {...props}
      />
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
