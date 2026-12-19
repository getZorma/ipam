import 'server-only';
import type { NetworkService } from '../../contracts/networks';
import { notImplementedService } from '../../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-08`.
 * AP-08 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const networkService: NetworkService = notImplementedService<NetworkService>(
  'AP-08',
  'networkService',
);
