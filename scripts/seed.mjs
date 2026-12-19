#!/usr/bin/env node
// @ts-check
/**
 * Zorma IPAM – Seed.
 *
 *   node scripts/seed.mjs          Pflicht-Stammdaten sicherstellen (Adressräume IPv4/IPv6)
 *   node scripts/seed.mjs --demo   Demodaten (Standorte, Kunden, Netze …) – AP-17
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
    // Demodaten gehören zu AP-17 (Abnahme) und werden über die Services angelegt.
    console.error('[seed] not implemented: AP-17 (--demo)');
    exitCode = 64;
  }
} catch (error) {
  exitCode = error instanceof MigrationError ? error.exitCode : 1;
  console.error(`[seed] FEHLER: ${error instanceof Error ? error.message : error}`);
} finally {
  await conn?.end().catch(() => {});
}
process.exit(exitCode);
