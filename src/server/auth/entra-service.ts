import 'server-only';
import type { EntraService } from '../contracts/auth';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-B2`.
 * AP-B2 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const entraService: EntraService = notImplementedService<EntraService>(
  'AP-B2',
  'entraService',
);
