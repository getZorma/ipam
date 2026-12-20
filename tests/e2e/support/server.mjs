#!/usr/bin/env node
// @ts-check
/**
 * Startet den App-Server für die E2E-Tests (von `playwright.config.ts` als `webServer`).
 *
 * Vor dem Start wird die Datenbank angelegt und migriert – der Server (Scheduler, erste Seite)
 * trifft so nie auf ein leeres Schema. Geleert und befüllt wird sie danach in `global-setup.ts`.
 *
 *   E2E_SERVER=dev    `next dev`   (Standard; schneller Start, Seiten werden bei Bedarf gebaut)
 *   E2E_SERVER=start  `next start` (Produktions-Build aus `pnpm build`; so läuft es in CI)
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { runMigrations, seedBaseData } from '../../../scripts/lib/migrator.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const port = process.env.E2E_PORT ?? '3100';
const mode = process.env.E2E_SERVER === 'start' ? 'start' : 'dev';
const databaseUrl = new URL(/** @type {string} */ (process.env.DATABASE_URL));
const adminUrl = new URL(/** @type {string} */ (process.env.E2E_DATABASE_ADMIN_URL));
const database = databaseUrl.pathname.replace(/^\//, '');

/** @param {URL} url @param {boolean} withDatabase */
const options = (url, withDatabase) => ({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  ...(withDatabase ? { database } : {}),
  charset: 'utf8mb4',
  timezone: 'Z',
});

if (!/^[A-Za-z0-9_]+$/.test(database)) {
  console.error(`[e2e] Unzulässiger Datenbankname: ${database}`);
  process.exit(2);
}
const admin = await mysql.createConnection(options(adminUrl, false));
await admin.query(
  `CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
);
await admin.end();
const conn = await mysql.createConnection(options(databaseUrl, true));
await runMigrations(conn);
await seedBaseData(conn);
await conn.end();
console.error(`[e2e] Datenbank ${database} bereit – starte next ${mode} auf Port ${port}`);

if (mode === 'start' && !existsSync(path.join(root, '.next', 'BUILD_ID'))) {
  console.error('[e2e] Kein Produktions-Build gefunden – zuerst `pnpm build` ausführen.');
  process.exit(2);
}

const next = path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next');
const child = spawn(process.execPath, [next, mode, '-p', port], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, PORT: port },
});
for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM'])) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
