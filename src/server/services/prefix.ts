import 'server-only';
import type { PrefixService } from '../contracts/prefixes';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-07`.
 * AP-07 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const prefixService: PrefixService = notImplementedService<PrefixService>(
  'AP-07',
  'prefixService',
);
