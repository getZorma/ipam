// @ts-check
/**
 * Migrationsläufer für Zorma IPAM (Vertrag: docs/contracts/migrate.md).
 *
 * - Liest SQL-Dateien aus `drizzle/` in der Reihenfolge von `drizzle/meta/_journal.json`.
 * - Buchführung in `__drizzle_migrations` – kompatibel zu `drizzle-orm/mysql2/migrator`.
 * - Nimmt den Advisory-Lock `GET_LOCK('ipam_migrate:<datenbank>')`, damit parallele Läufe warten.
 * - Hängt bewusst nur von `mysql2` ab (läuft im Standalone-Image ohne Build-Werkzeuge).
 *
 * MariaDB-DDL ist nicht transaktional: Bricht eine Migration mittendrin ab, hilft nur das
 * Backup des Updaters (B §3.4). Deshalb gilt die Expand/Contract-Regel.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_TABLE = '__drizzle_migrations';
export const LOCK_NAME = 'ipam_migrate';

/**
 * Lock-Name je Datenbank: `ipam_migrate:<datenbank>` (MariaDB erlaubt max. 64 Zeichen).
 * @param {Queryable} conn
 * @returns {Promise<string>}
 */
export async function migrateLockName(conn) {
  const [[row]] = await conn.query('SELECT DATABASE() AS db');
  return `${LOCK_NAME}:${row.db ?? ''}`.slice(0, 64);
}
export const SCHEMA_META_KEY = 'schema_meta';
export const DEFAULT_MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../drizzle',
);

/** Exit-Codes von `scripts/migrate.mjs` (Vertrag mit ipamctl / B6). */
export const EXIT = Object.freeze({
  OK: 0,
  /** Eine Migration ist fehlgeschlagen – Schema evtl. teilweise verändert. */
  MIGRATION_FAILED: 1,
  /** Konfiguration/Verbindung fehlerhaft – nichts verändert. */
  CONFIG: 2,
  /** Advisory-Lock nicht erhalten – nichts verändert. */
  LOCK_TIMEOUT: 3,
  /** Die Datenbank kennt Migrationen, die diese App-Version nicht kennt – nichts verändert. */
  SCHEMA_AHEAD: 4,
});

export class MigrationError extends Error {
  /**
   * @param {string} message
   * @param {number} exitCode
   * @param {{ cause?: unknown }} [options]
   */
  constructor(message, exitCode, options) {
    super(message, options);
    this.name = 'MigrationError';
    this.exitCode = exitCode;
  }
}

/**
 * @typedef {{ idx: number, tag: string, when: number, hash: string, statements: string[] }} Migration
 * @typedef {{ schemaVersion: number, latestVersion: number, applied: string[], pending: string[], ahead: boolean, minAppVersion: string | null }} MigrationStatus
 * @typedef {{ query: (sql: string, values?: unknown[]) => Promise<[any, any]> }} Queryable
 */

/**
 * @param {string} [dir]
 * @returns {Migration[]}
 */
export function readMigrations(dir = DEFAULT_MIGRATIONS_DIR) {
  const journalPath = path.join(dir, 'meta', '_journal.json');
  if (!existsSync(journalPath)) {
    throw new MigrationError(`Journal nicht gefunden: ${journalPath}`, EXIT.CONFIG);
  }
  /** @type {{ entries: { idx: number, tag: string, when: number }[] }} */
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  const entries = [...journal.entries].sort((a, b) => a.idx - b.idx);
  let lastWhen = -1;
  return entries.map((entry) => {
    if (entry.when <= lastWhen) {
      throw new MigrationError(
        `Journal nicht streng aufsteigend bei ${entry.tag} (when=${entry.when})`,
        EXIT.CONFIG,
      );
    }
    lastWhen = entry.when;
    const sqlText = readFileSync(path.join(dir, `${entry.tag}.sql`), 'utf8');
    return {
      idx: entry.idx,
      tag: entry.tag,
      when: entry.when,
      hash: createHash('sha256').update(sqlText).digest('hex'),
      statements: sqlText
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !isOnlyComments(s)),
    };
  });
}

/** @param {string} statement */
function isOnlyComments(statement) {
  return statement.split('\n').every((line) => line.trim() === '' || line.trim().startsWith('--'));
}

/**
 * @param {string} [dir]
 * @returns {string | null}
 */
export function readMinAppVersion(dir = DEFAULT_MIGRATIONS_DIR) {
  const file = path.join(dir, 'schema-meta.json');
  if (!existsSync(file)) return null;
  const meta = JSON.parse(readFileSync(file, 'utf8'));
  return typeof meta.minAppVersion === 'string' ? meta.minAppVersion : null;
}

/** @param {Queryable} conn */
async function ensureMigrationsTable(conn) {
  await conn.query(
    `CREATE TABLE IF NOT EXISTS \`${MIGRATIONS_TABLE}\` (
       id SERIAL PRIMARY KEY,
       hash TEXT NOT NULL,
       created_at BIGINT
     )`,
  );
}

/**
 * @param {Queryable} conn
 * @returns {Promise<{ hash: string, created_at: number }[]>}
 */
async function readApplied(conn) {
  const [tables] = await conn.query('SHOW TABLES LIKE ?', [MIGRATIONS_TABLE]);
  if (tables.length === 0) return [];
  const [rows] = await conn.query(
    `SELECT hash, created_at FROM \`${MIGRATIONS_TABLE}\` ORDER BY created_at ASC, id ASC`,
  );
  return rows.map((/** @type {any} */ r) => ({ hash: r.hash, created_at: Number(r.created_at) }));
}

/**
 * Stand ermitteln, ohne etwas zu verändern.
 * `schemaVersion` = Anzahl eingespielter Migrationen (0 = leere Datenbank).
 *
 * @param {Queryable} conn
 * @param {{ dir?: string }} [options]
 * @returns {Promise<MigrationStatus>}
 */
export async function getMigrationStatus(conn, options = {}) {
  const migrations = readMigrations(options.dir);
  const applied = await readApplied(conn);
  const lastApplied = applied.length ? applied[applied.length - 1].created_at : -1;
  const known = new Set(migrations.map((m) => m.when));
  const ahead = applied.some((row) => !known.has(row.created_at));
  return {
    schemaVersion: applied.length,
    latestVersion: migrations.length,
    applied: migrations.filter((m) => m.when <= lastApplied).map((m) => m.tag),
    pending: migrations.filter((m) => m.when > lastApplied).map((m) => m.tag),
    ahead,
    minAppVersion: readMinAppVersion(options.dir),
  };
}

/**
 * Spielt alle ausstehenden Migrationen ein (idempotent).
 *
 * @param {Queryable} conn  eine einzelne Verbindung (der Lock hängt an der Verbindung)
 * @param {{ dir?: string, lockTimeoutSec?: number, log?: (line: string) => void, writeSchemaMeta?: boolean }} [options]
 * @returns {Promise<MigrationStatus & { newlyApplied: string[] }>}
 */
export async function runMigrations(conn, options = {}) {
  const { dir, lockTimeoutSec = 60, log = () => {}, writeSchemaMeta = true } = options;
  const migrations = readMigrations(dir);

  const [[charset]] = await conn.query('SELECT @@character_set_database AS cs');
  if (charset.cs !== 'utf8mb4') {
    throw new MigrationError(
      `Datenbank-Zeichensatz ist '${charset.cs}', erwartet 'utf8mb4'`,
      EXIT.CONFIG,
    );
  }

  // GET_LOCK gilt serverweit – der Name enthält deshalb die Datenbank, damit Migrationen
  // verschiedener Datenbanken auf demselben Server (Tests, mehrere Instanzen) sich nicht blockieren.
  const lockName = await migrateLockName(conn);
  const [[lock]] = await conn.query('SELECT GET_LOCK(?, ?) AS acquired', [
    lockName,
    lockTimeoutSec,
  ]);
  if (Number(lock.acquired) !== 1) {
    throw new MigrationError(
      `Advisory-Lock '${lockName}' nach ${lockTimeoutSec}s nicht erhalten`,
      EXIT.LOCK_TIMEOUT,
    );
  }

  /** @type {string[]} */
  const newlyApplied = [];
  try {
    await conn.query("SET time_zone = '+00:00'");
    await ensureMigrationsTable(conn);
    const before = await getMigrationStatus(conn, { dir });
    if (before.ahead) {
      throw new MigrationError(
        'Die Datenbank enthält Migrationen, die diese Version nicht kennt (Schema ist neuer als die App)',
        EXIT.SCHEMA_AHEAD,
      );
    }
    const pending = migrations.filter((m) => before.pending.includes(m.tag));
    for (const migration of pending) {
      log(`Migration ${migration.tag}: ${migration.statements.length} Anweisungen`);
      for (const [i, statement] of migration.statements.entries()) {
        try {
          await conn.query(statement);
        } catch (cause) {
          throw new MigrationError(
            `Migration ${migration.tag} fehlgeschlagen bei Anweisung ${i + 1}/${migration.statements.length}: ${
              cause instanceof Error ? cause.message : String(cause)
            }`,
            EXIT.MIGRATION_FAILED,
            { cause },
          );
        }
      }
      await conn.query(`INSERT INTO \`${MIGRATIONS_TABLE}\` (hash, created_at) VALUES (?, ?)`, [
        migration.hash,
        migration.when,
      ]);
      newlyApplied.push(migration.tag);
    }

    const status = await getMigrationStatus(conn, { dir });
    if (writeSchemaMeta) {
      const last = migrations[migrations.length - 1];
      await conn.query(
        `INSERT INTO system_state (state_key, value) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = CURRENT_TIMESTAMP(3)`,
        [
          SCHEMA_META_KEY,
          JSON.stringify({
            schemaVersion: status.schemaVersion,
            tag: last ? last.tag : null,
            minAppVersion: status.minAppVersion,
            migratedAt: new Date().toISOString(),
          }),
        ],
      );
    }
    return { ...status, newlyApplied };
  } finally {
    await conn.query('SELECT RELEASE_LOCK(?)', [lockName]).catch(() => {});
  }
}

/**
 * Seed der Pflicht-Stammdaten (idempotent). Die Adressräume legt bereits die Migration an;
 * hier werden sie nur sichergestellt (z. B. nach manuellen Eingriffen).
 *
 * @param {Queryable} conn
 */
export async function seedBaseData(conn) {
  await conn.query(
    `INSERT INTO address_spaces (family, name) VALUES (4, 'IPv4'), (6, 'IPv6')
     ON DUPLICATE KEY UPDATE name = VALUES(name)`,
  );
}

/**
 * Verbindungsdaten aus der Umgebung. Reihenfolge:
 *   1. `MIGRATE_DATABASE_URL` / `DATABASE_URL` (mysql://user:pass@host:port/db)
 *   2. `DB_HOST`, `DB_PORT`, `DB_NAME` + Benutzer `DB_MIGRATE_USER` (Fallback `DB_USER`),
 *      Passwort aus `*_PASSWORD_FILE` (Docker-Secret) oder `*_PASSWORD`.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ migrate?: boolean }} [options]  migrate = true bevorzugt den Migrationsbenutzer
 * @returns {import('mysql2').ConnectionOptions}
 */
export function resolveDbConfig(env = process.env, options = {}) {
  const base = {
    charset: 'utf8mb4',
    timezone: 'Z',
    multipleStatements: false,
    supportBigNumbers: true,
    connectTimeout: 10_000,
  };
  const url = (options.migrate && env.MIGRATE_DATABASE_URL) || env.DATABASE_URL;
  if (url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new MigrationError('DATABASE_URL ist keine gültige URL', EXIT.CONFIG);
    }
    return {
      ...base,
      host: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : 3306,
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      database: parsed.pathname.replace(/^\//, ''),
    };
  }
  /** @param {string} name */
  const secret = (name) => {
    const file = env[`${name}_FILE`];
    if (file) return readFileSync(file, 'utf8').trim();
    return env[name];
  };
  const useMigrateUser = options.migrate && env.DB_MIGRATE_USER;
  const host = env.DB_HOST;
  const database = env.DB_NAME;
  const user = useMigrateUser ? env.DB_MIGRATE_USER : env.DB_USER;
  if (!host || !database || !user) {
    throw new MigrationError(
      'Datenbank nicht konfiguriert: DATABASE_URL oder DB_HOST/DB_NAME/DB_USER setzen',
      EXIT.CONFIG,
    );
  }
  return {
    ...base,
    host,
    port: env.DB_PORT ? Number(env.DB_PORT) : 3306,
    user,
    password: useMigrateUser ? secret('DB_MIGRATE_PASSWORD') : secret('DB_PASSWORD'),
    database,
  };
}
