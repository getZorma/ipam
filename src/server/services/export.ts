import 'server-only';
import type { ExportService } from '../contracts/import-export';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-16`.
 * AP-16 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const exportService: ExportService = notImplementedService<ExportService>(
  'AP-16',
  'exportService',
);
