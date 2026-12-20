#!/usr/bin/env node
// @ts-check
/**
 * Zorma IPAM – Seed.
 *
 *   node scripts/seed.mjs          Pflicht-Stammdaten sicherstellen (Adressräume IPv4/IPv6)
 *
 * Demodaten (Standorte, Kunden, Netze, Konten je Rolle) legt `pnpm db:seed:demo` an
 * (scripts/seed-demo.ts, über die Services; nur Entwicklung/Test – siehe docs/DEMO.md).
 *
 * Idempotent. Setzt ein migriertes Schema voraus (`pnpm db:migrate`).
 */
import { parseArgs } from 'node:util';
import mysql from 'mysql2/promise';
import { EXIT, MigrationError, resolveDbConfig, seedBaseData } from './lib/migrator.mjs';

const { values: args } = parseArgs({ options: { demo: { type: 'boolean', default: false } } });

/** @type {import('mysql2/promise').Connection | undefined} */
let conn;
let exitCode = EXIT.OK;
try {
  conn = await mysql.createConnection(resolveDbConfig(process.env));
  await seedBaseData(conn);
  console.error('[seed] Adressräume vorhanden (IPv4, IPv6)');
  if (args.demo) {
    // Demodaten entstehen über die Services und brauchen deshalb die TypeScript-Quellen.
    console.error('[seed] Demodaten: `pnpm db:seed:demo` verwenden (scripts/seed-demo.ts).');
    exitCode = 64;
  }
} catch (error) {
  exitCode = error instanceof MigrationError ? error.exitCode : 1;
  console.error(`[seed] FEHLER: ${error instanceof Error ? error.message : error}`);
} finally {
  await conn?.end().catch(() => {});
}
process.exit(exitCode);
