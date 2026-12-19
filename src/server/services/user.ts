import 'server-only';
import type { UserService } from '../contracts/users';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-06`.
 * AP-06 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const userService: UserService = notImplementedService<UserService>('AP-06', 'userService');
