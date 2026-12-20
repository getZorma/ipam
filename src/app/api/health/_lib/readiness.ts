/**
 * Bereitschaftsprüfung (AP-B5, Vertrag: docs/contracts/migrate.md „Health-Vertrag“).
 *
 * - `db`: eine Abfrage auf `system_state` gelingt (innerhalb von {@link DB_TIMEOUT_MS}).
 * - `schemaVersion`: aus `system_state.schema_meta` (schreibt `scripts/migrate.mjs`).
 * - `expectedSchemaVersion`: Anzahl der Migrationen, die dieses Image mitbringt
 *   (`drizzle/meta/_journal.json`).
 * - `schemaCompatible`: `schemaVersion >= expectedSchemaVersion` (Expand-Regel: eine ältere
 *   App läuft mit neuerem Schema) und `appVersion >= schema_meta.minAppVersion`.
 */
import 'server-only';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { compareVersions, VERSION_PATTERN } from '@zorma-ipam/updater-contract/schemas';
import { ZodError } from 'zod';
import type { HealthReady } from '@/server/contracts/system';
import { systemStateService } from '@/server/services/system-state';

export const DB_TIMEOUT_MS = 3_000;

let cachedExpected: number | undefined;
let cachedVersion: string | undefined;

/** Anzahl der Migrationen im Image; die Datei ändert sich zur Laufzeit nicht. */
export function expectedSchemaVersion(): number {
  if (cachedExpected !== undefined) return cachedExpected;
  const dir = process.env.IPAM_DRIZZLE_DIR ?? path.join(process.cwd(), 'drizzle');
  const journal = JSON.parse(readFileSync(path.join(dir, 'meta', '_journal.json'), 'utf8')) as {
    entries: unknown[];
  };
  cachedExpected = journal.entries.length;
  return cachedExpected;
}

/** Version der laufenden App: Build-Argument `APP_VERSION` (Image), sonst `package.json`. */
export function appVersion(): string {
  if (cachedVersion !== undefined) return cachedVersion;
  let version = process.env.APP_VERSION?.replace(/^v/, '');
  if (!version || !VERSION_PATTERN.test(version)) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
        version?: string;
      };
      version = pkg.version;
    } catch {
      version = undefined;
    }
  }
  cachedVersion = version && VERSION_PATTERN.test(version) ? version : '0.0.0';
  return cachedVersion;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('db_timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function checkReadiness(): Promise<HealthReady> {
  const version = appVersion();
  const expected = expectedSchemaVersion();
  const base = {
    version,
    expectedSchemaVersion: expected,
  };

  let schemaVersion: number | null = null;
  let minAppVersion: string | null = null;
  let maintenance = false;
  let db: HealthReady['db'] = 'ok';

  try {
    const [meta, maintenanceState] = await withTimeout(
      Promise.all([systemStateService.get('schema_meta'), systemStateService.get('maintenance')]),
      DB_TIMEOUT_MS,
    );
    schemaVersion = meta?.schemaVersion ?? null;
    minAppVersion = meta?.minAppVersion ?? null;
    maintenance = maintenanceState?.enabled === true;
  } catch (error) {
    // Ein unlesbarer Wert (Schema verletzt) heißt: DB erreichbar, aber Schema unbrauchbar.
    if (!(error instanceof ZodError)) db = 'error';
  }

  const schemaCompatible =
    db === 'ok' &&
    schemaVersion !== null &&
    schemaVersion >= expected &&
    (minAppVersion === null || compareVersions(version, minAppVersion) >= 0);

  return {
    ...base,
    status: db === 'ok' && schemaCompatible ? 'ok' : 'unavailable',
    db,
    schemaVersion,
    schemaCompatible,
    maintenance,
  };
}

/** Nur für Tests. */
export function resetReadinessCache(): void {
  cachedExpected = undefined;
  cachedVersion = undefined;
}
