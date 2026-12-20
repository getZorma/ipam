'use client';

import {
  type UseServerActionOptions,
  useServerAction,
} from '@/components/common/use-server-action';
import type { Outcome } from './types';

type Value<T> = { value: T; mock: boolean };

/** Die Komponenten reichen die Server Action als Thunk durch; die Wiederholung nach Step-up ruft ihn erneut auf. */
const runThunk = <T>(thunk: () => Promise<Outcome<T>>) => thunk();

/**
 * `useServerAction()` (AP-05) für Callbacks der Adress-/Netz-Komponenten: Toast, Fehlertext aus
 * `errors.json`, Step-up bei `reauth_required` (einmalige Wiederholung) und der Mock-Hinweis
 * (`{ mock: true }` im Ergebnis).
 */
export function useOutcomeAction<T>(options: UseServerActionOptions<Value<T>> = {}) {
  return useServerAction<() => Promise<Outcome<T>>, Value<T>>(runThunk<T>, options);
}
