import 'server-only';
import type { VlanService } from '../contracts/sites';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-04`.
 * AP-04 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const vlanService: VlanService = notImplementedService<VlanService>('AP-04', 'vlanService');
