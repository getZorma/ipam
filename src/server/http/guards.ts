/**
 * Vorprüfungen der Wrapper, die Plan B liefert: Wartungsmodus und Rate-Limit – Besitzer AP-B1.
 */
import 'server-only';
import { rateLimiter } from '../auth/rate-limiter';
import type { RateLimitRule } from '../contracts/auth';
import { MaintenanceError, RateLimitedError } from '../errors';
import { systemStateService } from '../services/system-state';

/**
 * Lehnt schreibende Zugriffe im Wartungsmodus ab (`MaintenanceError`, 503). Lesen bleibt möglich.
 *
 * Der Zustand kommt aus `system_state.maintenance` (schreibt `ipamctl` während eines Updates,
 * B §3.4) und ist höchstens 5 s gecacht. Ist er nicht lesbar, gilt der Zugriff als gesperrt
 * (fail-closed) – während einer Migration darf nichts geschrieben werden, was ein Restore
 * verlieren würde.
 *
 * Ausnahmen setzen die Wrapper über `exempt`: Endpunkte des Web-Updaters (Recht
 * `system.update`) und ausdrücklich freigegebene Vorgänge (`allowDuringMaintenance`, z. B.
 * die Re-Authentifizierung vor einem Rollback). An- und Abmelden laufen über
 * `publicApi`/`publicAction` und sind nicht betroffen.
 */
export async function assertWritable(options: { exempt?: boolean } = {}): Promise<void> {
  if (options.exempt) return;
  let maintenance: boolean;
  try {
    maintenance = await systemStateService.isMaintenance();
  } catch (error) {
    throw new MaintenanceError({ cause: error });
  }
  if (maintenance) throw new MaintenanceError();
}

/** Zählt einen Treffer und wirft `RateLimitedError` (429, `Retry-After`) bei Überschreitung. */
export async function enforceRateLimit(rule: RateLimitRule, key: string): Promise<void> {
  const result = await rateLimiter.hit(rule, key);
  if (!result.allowed) throw new RateLimitedError(result.retryAfterSeconds);
}
