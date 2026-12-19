import 'server-only';
import type { LoginService } from '../contracts/auth';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-B1`.
 * AP-B1 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const loginService: LoginService = notImplementedService<LoginService>(
  'AP-B1',
  'loginService',
);
