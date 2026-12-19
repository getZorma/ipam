import 'server-only';
import type { SystemSettingsService } from '../contracts/system';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-B8`.
 * AP-B8 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const systemSettingsService: SystemSettingsService =
  notImplementedService<SystemSettingsService>('AP-B8', 'systemSettingsService');
