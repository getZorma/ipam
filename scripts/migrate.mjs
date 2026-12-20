#!/usr/bin/env node
// @ts-check
/**
 * Zorma IPAM – Datenbankmigration.
 *
 *   node scripts/migrate.mjs [--status] [--json] [--lock-timeout <s>] [--dir <pfad>]
 *
 * Idempotent; nimmt GET_LOCK('ipam_migrate:<datenbank>'); gibt die Schemaversion aus.
 * stdout: letzte Zeile `SCHEMA_VERSION=<n>` (mit --json genau ein JSON-Objekt),
 * Protokoll auf stderr. Exit-Codes: 0 ok · 1 Migration fehlgeschlagen · 2 Konfiguration/
 * Verbindung · 3 Lock-Timeout · 4 Schema neuer als App. Vertrag: docs/contracts/migrate.md
 *
 * In Produktion ruft ausschließlich der Updater-Job dieses Skript auf (nie der App-Start).
 */
import { parseArgs } from 'node:util';
import mysql from 'mysql2/promise';
import {
  EXIT,
  MigrationError,
  getMigrationStatus,
  resolveDbConfig,
  runMigrations,
  seedBaseData,
} from './lib/migrator.mjs';

const { values: args } = parseArgs({
  options: {
    status: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    'lock-timeout': { type: 'string', default: process.env.MIGRATE_LOCK_TIMEOUT ?? '60' },
    dir: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (args.help) {
  console.error(
    'Aufruf: node scripts/migrate.mjs [--status] [--json] [--lock-timeout <s>] [--dir <pfad>]',
  );
  process.exit(EXIT.OK);
}

/** @param {string} line */
const log = (line) => console.error(`[migrate] ${line}`);

/** @param {Record<string, unknown>} result */
function emit(result) {
  if (args.json) {
    console.log(JSON.stringify(result));
  } else {
    if (Array.isArray(result.pending)) console.log(`PENDING=${result.pending.length}`);
    console.log(`SCHEMA_VERSION=${result.schemaVersion ?? ''}`);
  }
}

/** @type {import('mysql2/promise').Connection | undefined} */
let conn;
let exitCode = EXIT.OK;
try {
  const lockTimeoutSec = Number(args['lock-timeout']);
  if (!Number.isFinite(lockTimeoutSec) || lockTimeoutSec < 0) {
    throw new MigrationError('--lock-timeout erwartet eine Zahl ≥ 0', EXIT.CONFIG);
  }
  try {
    conn = await mysql.createConnection(resolveDbConfig(process.env, { migrate: true }));
  } catch (cause) {
    if (cause instanceof MigrationError) throw cause;
    throw new MigrationError(
      `Verbindung zur Datenbank fehlgeschlagen: ${cause instanceof Error ? cause.message : cause}`,
      EXIT.CONFIG,
      { cause },
    );
  }

  if (args.status) {
    const status = await getMigrationStatus(conn, { dir: args.dir });
    if (status.ahead) exitCode = EXIT.SCHEMA_AHEAD;
    emit({ ok: !status.ahead, ...status });
  } else {
    const result = await runMigrations(conn, { dir: args.dir, lockTimeoutSec, log });
    await seedBaseData(conn);
    log(
      result.newlyApplied.length
        ? `Fertig: ${result.newlyApplied.length} Migration(en) eingespielt, Schemaversion ${result.schemaVersion}`
        : `Bereits aktuell, Schemaversion ${result.schemaVersion}`,
    );
    emit({ ok: true, ...result });
  }
} catch (error) {
  exitCode = error instanceof MigrationError ? error.exitCode : EXIT.MIGRATION_FAILED;
  const message = error instanceof Error ? error.message : String(error);
  log(`FEHLER: ${message}`);
  if (args.json) console.log(JSON.stringify({ ok: false, exitCode, error: message }));
} finally {
  await conn?.end().catch(() => {});
}
process.exit(exitCode);
