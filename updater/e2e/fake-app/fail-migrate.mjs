// Fehlschlagende Migration (nur E2E): verändert das Schema teilweise, dann Exit 1.
import { readFileSync } from 'node:fs';
import mysql from 'mysql2/promise';

const conn = await mysql.createConnection({
  host: process.env.DB_HOST,
  user: process.env.DB_MIGRATE_USER,
  password: readFileSync(process.env.DB_MIGRATE_PASSWORD_FILE, 'utf8').trim(),
  database: process.env.DB_NAME,
});
await conn.query('CREATE TABLE half_migrated (id INT)');
await conn.query(
  "UPDATE system_state SET value = JSON_SET(value, '$.schemaVersion', 99) WHERE state_key = 'schema_meta'",
);
await conn.end();
console.error('[migrate] Migration 0002_kaputt fehlgeschlagen');
console.log(
  JSON.stringify({ ok: false, exitCode: 1, error: 'Migration 0002_kaputt fehlgeschlagen' }),
);
process.exit(1);
