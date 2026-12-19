import 'server-only';
import type { SecretBox } from '../contracts/auth';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-B3`.
 * AP-B3 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const secretBox: SecretBox = notImplementedService<SecretBox>('AP-B3', 'secretBox');
