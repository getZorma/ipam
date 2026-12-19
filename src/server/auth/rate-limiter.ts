import 'server-only';
import type { RateLimiter } from '../contracts/auth';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-B1`.
 * AP-B1 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const rateLimiter: RateLimiter = notImplementedService<RateLimiter>('AP-B1', 'rateLimiter');
