import 'server-only';
import type { AuditService } from '../contracts/audit';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-03`.
 * AP-03 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const auditService: AuditService = notImplementedService<AuditService>(
  'AP-03',
  'auditService',
);
