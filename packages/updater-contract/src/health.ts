/**
 * Health-Vertrag der App (Plan B §3.2, §3.5) – gelesen vom Container-Healthcheck,
 * vom Updater (Schritt „verify“) und von `setup.sh status`.
 *
 *   GET /api/health/live    Prozess läuft (keine DB-Abfrage)
 *   GET /api/health/ready   DB erreichbar und Schema kompatibel; 200 nur bei `status = 'ok'`,
 *                           sonst 503. Von außen blockt der Proxy `/api/health/*`.
 */
import { z } from 'zod';
import { versionSchema } from './version';

export const HEALTH_LIVE_PATH = '/api/health/live';
export const HEALTH_READY_PATH = '/api/health/ready';

export const healthLiveSchema = z.object({ status: z.literal('ok') });
export type HealthLive = z.infer<typeof healthLiveSchema>;

export const healthReadySchema = z.object({
  status: z.enum(['ok', 'unavailable']),
  /** Version der laufenden App (aus `package.json` bzw. Build-Argument). */
  version: versionSchema,
  db: z.enum(['ok', 'error']),
  /** Schemaversion der Datenbank; `null`, wenn nicht lesbar. */
  schemaVersion: z.number().int().nullable(),
  /** Schemaversion, die diese App-Version mitbringt (Anzahl ihrer Migrationen). */
  expectedSchemaVersion: z.number().int(),
  /**
   * `true`, wenn die App mit dem DB-Schema arbeiten kann:
   * `schemaVersion >= expectedSchemaVersion` (Expand-Regel: ältere App läuft mit neuerem Schema)
   * und `appVersion >= schema_meta.minAppVersion`.
   */
  schemaCompatible: z.boolean(),
  /** Wartungsmodus aktiv (App ist read-only). */
  maintenance: z.boolean(),
});
export type HealthReady = z.infer<typeof healthReadySchema>;
