/**
 * Vertrag von `scripts/migrate.mjs` im App-Image (Plan B §3.5, Gesamtplan §3).
 * `ipamctl` startet das Skript als einmaligen Swarm-Job mit dem Benutzer `ipam_migrate`.
 */
import { z } from 'zod';

export const MIGRATE_COMMAND = ['node', 'scripts/migrate.mjs', '--json'] as const;
/** Präfix; der tatsächliche Lock heißt `ipam_migrate:<datenbank>`. */
export const MIGRATE_LOCK_NAME = 'ipam_migrate';

export const MIGRATE_EXIT = {
  OK: 0,
  /** Eine Migration ist fehlgeschlagen – Schema evtl. teilweise verändert ⇒ Restore. */
  MIGRATION_FAILED: 1,
  /** Konfiguration/Verbindung fehlerhaft – nichts verändert. */
  CONFIG: 2,
  /** Advisory-Lock nicht erhalten – nichts verändert. */
  LOCK_TIMEOUT: 3,
  /** Datenbank ist neuer als die App – nichts verändert. */
  SCHEMA_AHEAD: 4,
} as const;

/** Exit-Codes, nach denen die Datenbank garantiert unverändert ist. */
export const MIGRATE_EXIT_UNCHANGED: readonly number[] = [
  MIGRATE_EXIT.CONFIG,
  MIGRATE_EXIT.LOCK_TIMEOUT,
  MIGRATE_EXIT.SCHEMA_AHEAD,
];

/** Einzige stdout-Zeile bei `--json`. */
export const migrateOutputSchema = z.union([
  z.object({
    ok: z.literal(true),
    /** Anzahl eingespielter Migrationen. */
    schemaVersion: z.number().int().nonnegative(),
    latestVersion: z.number().int().nonnegative(),
    applied: z.array(z.string()),
    pending: z.array(z.string()),
    ahead: z.boolean(),
    minAppVersion: z.string().nullable(),
    newlyApplied: z.array(z.string()).optional(),
  }),
  z.object({ ok: z.literal(false), exitCode: z.number().int(), error: z.string() }),
]);
export type MigrateOutput = z.infer<typeof migrateOutputSchema>;

/** Wert von `system_state.schema_meta`, den das Skript nach jedem Lauf schreibt. */
export const schemaMetaSchema = z.object({
  schemaVersion: z.number().int().nonnegative(),
  tag: z.string().nullable(),
  minAppVersion: z.string().nullable(),
  migratedAt: z.iso.datetime(),
});
export type SchemaMeta = z.infer<typeof schemaMetaSchema>;

/**
 * Wartungsmodus: `system_state.state_key = 'maintenance'`. `ipamctl` schreibt die Zeile per SQL
 * (Schritt `maintenance_on`/`maintenance_off`); die App liest sie und lehnt Schreibzugriffe ab.
 */
export const MAINTENANCE_STATE_KEY = 'maintenance';
export const SCHEMA_META_STATE_KEY = 'schema_meta';

export const maintenanceStateSchema = z.object({
  enabled: z.boolean(),
  /** z. B. `update 1.2.0 → 1.3.0`. */
  reason: z.string().nullable(),
  since: z.iso.datetime().nullable(),
  jobId: z.string().nullable(),
});
export type MaintenanceState = z.infer<typeof maintenanceStateSchema>;
