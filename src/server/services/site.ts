import 'server-only';
import type { SiteService } from '../contracts/sites';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-04`.
 * AP-04 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const siteService: SiteService = notImplementedService<SiteService>('AP-04', 'siteService');
