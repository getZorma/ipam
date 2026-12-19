/**
 * Vorprüfungen der Wrapper, die Plan B liefert: Wartungsmodus und Rate-Limit.
 *
 * ACHTUNG – Stubs aus AP-00: Beide Funktionen lassen derzeit alles durch. AP-B1 implementiert
 * sie (Wartungsmodus aus `system_state.maintenance`, kurz gecacht; Rate-Limit über
 * `rate_limit_buckets`). Die Aufrufstellen in `withApi`/`authedAction` stehen bereits.
 */
import 'server-only';
import type { RateLimitRule } from '../contracts/auth';

/**
 * Lehnt schreibende Zugriffe im Wartungsmodus ab (`MaintenanceError`, 503). Lesen bleibt möglich.
 * Ausnahme: Akteure mit `system.update` dürfen den Updater weiter bedienen.
 */
export async function assertWritable(): Promise<void> {
  // not implemented: AP-B1 (assertWritable) – bis dahin gibt es keinen Wartungsmodus.
}

/** Zählt einen Treffer und wirft `RateLimitedError` (429) bei Überschreitung. */
export async function enforceRateLimit(_rule: RateLimitRule, _key: string): Promise<void> {
  // not implemented: AP-B1 (enforceRateLimit) – bis dahin ohne Begrenzung.
}
