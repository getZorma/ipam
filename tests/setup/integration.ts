/**
 * Setup je Integrationstest-Datei: eigene, frisch migrierte Datenbank (Plan A §5.1).
 * Setzt `DATABASE_URL`, sodass `getDb()` und alle Services/Repos unverändert funktionieren.
 */
import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, inject } from 'vitest';
import { resetEnvCache } from '@/server/config/env';
import { closeDb } from '@/server/db/client';
import { runMigrations } from '../../scripts/lib/migrator.mjs';

let adminUrl: URL;
let database: string;

beforeAll(async () => {
  adminUrl = new URL(inject('dbAdminUrl'));
  database = `ipam_t_${randomBytes(6).toString('hex')}`;

  const connection = await mysql.createConnection({
    host: adminUrl.hostname,
    port: Number(adminUrl.port || 3306),
    user: decodeURIComponent(adminUrl.username),
    password: decodeURIComponent(adminUrl.password),
    charset: 'utf8mb4',
  });
  try {
    await connection.query(
      `CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    await connection.query(`USE \`${database}\``);
    await runMigrations(connection);
  } finally {
    await connection.end();
  }

  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  process.env.DATABASE_URL = url.toString();
  process.env.TEST_DATABASE_NAME = database;
  resetEnvCache();
});

afterAll(async () => {
  await closeDb();
  if (!adminUrl || !database) return;
  const connection = await mysql.createConnection({
    host: adminUrl.hostname,
    port: Number(adminUrl.port || 3306),
    user: decodeURIComponent(adminUrl.username),
    password: decodeURIComponent(adminUrl.password),
  });
  try {
    await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
  } finally {
    await connection.end();
  }
});
