import 'server-only';
import type { ImportService } from '../contracts/import-export';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-16`.
 * AP-16 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const importService: ImportService = notImplementedService<ImportService>(
  'AP-16',
  'importService',
);
