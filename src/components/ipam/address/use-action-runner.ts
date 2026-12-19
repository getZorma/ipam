'use client';

import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { requestReauth } from './reauth';
import type { Outcome } from './types';

export interface RunOptions {
  /** Erfolgsmeldung (Toast). Bei Mock-Antworten erscheint stattdessen der Mock-Hinweis. */
  success?: string;
  /** Fehler nicht als Toast ausgeben (Formulare zeigen sie selbst). */
  silent?: boolean;
}

/**
 * Führt eine Server Action aus: Fehlertext aus `errors.json`, Mock-Hinweis und Step-up
 * (`reauth_required` → Dialog → einmalige Wiederholung). Wird nach dem Merge von AP-05 durch
 * dessen `useServerAction()` ersetzt; die Signatur bleibt bewusst ähnlich.
 */
export function useActionRunner() {
  const tErrors = useTranslations('errors');
  const tAddresses = useTranslations('addresses');
  const [pending, setPending] = useState(false);

  const run = useCallback(
    async <T>(action: () => Promise<Outcome<T>>, options: RunOptions = {}): Promise<Outcome<T>> => {
      setPending(true);
      try {
        let result = await action();
        if (!result.ok && result.error.code === 'reauth_required') {
          const raw = result.error.details?.maxAgeMinutes;
          const confirmed = await requestReauth(typeof raw === 'number' ? raw : null);
          if (confirmed) result = await action();
        }
        if (result.ok) {
          if (result.data.mock) toast.info(tAddresses('mockNotice'));
          else if (options.success) toast.success(options.success);
        } else if (!options.silent) {
          toast.error(tErrors(result.error.code));
        }
        return result;
      } finally {
        setPending(false);
      }
    },
    [tAddresses, tErrors],
  );

  return { run, pending };
}
