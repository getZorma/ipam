/**
 * Mock-Strategie der UI-Pakete (Gesamtplan §4: „UI zunächst gegen Mocks der Verträge“).
 *
 * Seiten und Server Actions rufen IMMER den echten Service auf. Solange dessen Arbeitspaket
 * noch nicht gemergt ist, wirft der Vertrags-Stub `NotImplementedError`; nur dann – und nur
 * mit `IPAM_UI_MOCKS=1` außerhalb der Produktion – liefert `withMockFallback` die Mock-Daten.
 * Sobald der Service da ist, greift automatisch die echte Implementierung; die Mocks werden
 * toter Code und in Welle 3 entfernt (Suche nach `withMockFallback(`).
 *
 *   const page = await withMockFallback(
 *     () => prefixService.children(actor, null),
 *     () => mockPrefixTree,                       // eigene Fixtures oder @/server/mocks/fixtures
 *   );
 */
import 'server-only';
import { NotImplementedError } from '../errors';

export function uiMocksEnabled(): boolean {
  return process.env.IPAM_UI_MOCKS === '1' && process.env.NODE_ENV !== 'production';
}

export async function withMockFallback<T>(
  real: () => Promise<T>,
  mock: () => T | Promise<T>,
): Promise<T> {
  try {
    return await real();
  } catch (error) {
    if (error instanceof NotImplementedError && uiMocksEnabled()) return mock();
    throw error;
  }
}
