'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { hasReauthHandler, requestReauth } from '@/lib/client/reauth';
import type { ActionResult, ProblemDetails } from '@/server/contracts/problem';
import { useProblemMessage } from './problem-message';

/** Form einer mit `authedAction(...)` erzeugten Server Action, wie sie im Client ankommt. */
export type ServerActionFn<I, R> = (input: I) => Promise<ActionResult<R>>;

export interface UseServerActionOptions<R> {
  /** Text für den Erfolgs-Toast; `false` unterdrückt ihn. Standard: „Gespeichert“. */
  successMessage?: string | false;
  /** Fehler-Toast unterdrücken (z. B. wenn der Aufrufer Feldfehler selbst anzeigt). */
  silentErrors?: boolean;
  /** Nach Erfolg `router.refresh()` aufrufen, damit Server Components neu laden. */
  refreshOnSuccess?: boolean;
  onSuccess?: (data: R) => void;
  onError?: (error: ProblemDetails) => void;
}

export interface UseServerAction<I, R> {
  /** Führt die Aktion aus; wirft nie. */
  run: (input: I) => Promise<ActionResult<R>>;
  pending: boolean;
  /** Letzter Fehler (`null` nach Erfolg oder `reset()`). */
  error: ProblemDetails | null;
  reset: () => void;
}

const isMockResult = (data: unknown): boolean =>
  typeof data === 'object' && data !== null && (data as { mock?: unknown }).mock === true;

/**
 * Führt eine Server Action aus (Plan A §4, AP-05):
 *  - Ergebnis `ActionResult` → bei Erfolg Toast, `onSuccess`, optional `router.refresh()`;
 *  - Fehler → Text aus `errors.json` nach Fehlercode (Toast + `error`), `onError`;
 *  - `reauth_required` → Step-up-Dialog (`requestReauth`), danach genau eine Wiederholung;
 *  - Mock-Modus (`{ mock: true }` im Ergebnis, siehe docs/ARBEITSPAKETE.md §0.5) → Hinweis „Mock“.
 */
export function useServerAction<I, R>(
  action: ServerActionFn<I, R>,
  options: UseServerActionOptions<R> = {},
): UseServerAction<I, R> {
  const router = useRouter();
  const tCommon = useTranslations('common');
  const messageFor = useProblemMessage();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ProblemDetails | null>(null);
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const run = useCallback(
    async (input: I): Promise<ActionResult<R>> => {
      const opts = optionsRef.current;
      setPending(true);
      setError(null);
      let result: ActionResult<R>;
      try {
        result = await action(input);
        if (!result.ok && result.error.code === 'reauth_required' && hasReauthHandler()) {
          const maxAge = Number(result.error.details?.maxAgeMinutes);
          const confirmed = await requestReauth(
            Number.isFinite(maxAge) && maxAge > 0 ? { maxAgeMinutes: maxAge } : {},
          );
          if (confirmed) result = await action(input);
          else toast.info(tCommon('feedback.reauthDeclined'));
        }
      } catch (cause) {
        // Server Actions werfen nie (authedAction); ein Netzwerkfehler erreicht uns hier.
        result = {
          ok: false,
          error: {
            type: 'urn:zorma-ipam:problem:upstream_unavailable',
            title: cause instanceof Error ? cause.message : 'upstream_unavailable',
            status: 503,
            code: 'upstream_unavailable',
          },
        };
      }

      if (result.ok) {
        if (isMockResult(result.data)) toast.info(tCommon('form.mock'));
        else if (opts.successMessage !== false) {
          toast.success(opts.successMessage ?? tCommon('form.saved'));
        }
        opts.onSuccess?.(result.data);
        if (opts.refreshOnSuccess) router.refresh();
      } else {
        setError(result.error);
        const alreadyShown = result.error.code === 'reauth_required' && hasReauthHandler();
        if (!opts.silentErrors && !alreadyShown) {
          const reference = result.error.instance
            ? tCommon('feedback.reference', { id: result.error.instance })
            : undefined;
          toast.error(messageFor(result.error), { description: reference });
        }
        opts.onError?.(result.error);
      }
      setPending(false);
      return result;
    },
    [action, messageFor, router, tCommon],
  );

  const reset = useCallback(() => setError(null), []);
  return { run, pending, error, reset };
}
