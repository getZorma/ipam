import 'server-only';
import type { StatsService } from '../contracts/search';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-15`.
 * AP-15 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const statsService: StatsService = notImplementedService<StatsService>(
  'AP-15',
  'statsService',
);
