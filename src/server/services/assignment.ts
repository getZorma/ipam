import 'server-only';
import type { AssignmentService } from '../contracts/assignments';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-10`.
 * AP-10 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const assignmentService: AssignmentService = notImplementedService<AssignmentService>(
  'AP-10',
  'assignmentService',
);
