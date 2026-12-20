import 'server-only';
import { withMockFallback } from '@/server/mocks/fallback';

export interface MockableValue<T> {
  value: T;
  /** `true`, wenn die Antwort aus den UI-Mocks stammt (Service noch nicht umgesetzt). */
  mock: boolean;
}

/**
 * Wie `withMockFallback`, merkt sich aber, ob die Mock-Antwort verwendet wurde – die Oberfläche
 * zeigt dann den Hinweis „Mock“ (docs/ARBEITSPAKETE.md §0.5). Welle 3 entfernt diese Datei.
 */
export async function withMockFlag<T>(
  real: () => Promise<T>,
  mock: () => T | Promise<T>,
): Promise<MockableValue<T>> {
  let mocked = false;
  const value = await withMockFallback(real, () => {
    mocked = true;
    return mock();
  });
  return { value, mock: mocked };
}
