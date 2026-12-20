/**
 * Vertragstest für `scripts/migrate.mjs` (docs/contracts/migrate.md): idempotent,
 * GET_LOCK('ipam_migrate:<datenbank>'), Exit-Codes, Ausgabe der Schemaversion.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { MIGRATE_EXIT, migrateOutputSchema } from '@zorma-ipam/updater-contract/schemas';

const run = promisify(execFile);
const script = path.resolve(import.meta.dirname, '../../scripts/migrate.mjs');

let admin: mysql.Connection;
let database: string;
let databaseUrl: string;

async function migrate(args: string[] = [], env: Record<string, string> = {}) {
  try {
    const { stdout, stderr } = await run(process.execPath, [script, ...args], {
      env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', DATABASE_URL: databaseUrl, ...env },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}

beforeAll(async () => {
  const adminUrl = new URL(inject('dbAdminUrl'));
  database = `ipam_m_${randomBytes(6).toString('hex')}`;
  admin = await mysql.createConnection({
    host: adminUrl.hostname,
    port: Number(adminUrl.port || 3306),
    user: decodeURIComponent(adminUrl.username),
    password: decodeURIComponent(adminUrl.password),
  });
  await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`);
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  databaseUrl = url.toString();
});

afterAll(async () => {
  await admin?.query(`DROP DATABASE IF EXISTS \`${database}\``);
  await admin?.end();
});

describe('scripts/migrate.mjs', () => {
  it('meldet auf leerer Datenbank Schemaversion 0 mit ausstehenden Migrationen', async () => {
    const result = await migrate(['--status']);
    expect(result.code).toBe(MIGRATE_EXIT.OK);
    expect(result.stdout).toContain('SCHEMA_VERSION=0');
    expect(result.stdout).toMatch(/PENDING=[1-9]/);
  });

  it('migriert, gibt die Schemaversion aus und ist idempotent', async () => {
    const first = await migrate(['--json']);
    expect(first.code).toBe(MIGRATE_EXIT.OK);
    const output = migrateOutputSchema.parse(JSON.parse(first.stdout.trim()));
    expect(output).toMatchObject({ ok: true, pending: [], ahead: false });
    if (!output.ok) throw new Error('unerwartet');
    expect(output.schemaVersion).toBe(output.latestVersion);
    expect(output.newlyApplied).toHaveLength(output.schemaVersion);

    const second = await migrate();
    expect(second.code).toBe(MIGRATE_EXIT.OK);
    expect(second.stdout.trim().split('\n').at(-1)).toBe(`SCHEMA_VERSION=${output.schemaVersion}`);

    const [rows] = await admin.query(`SELECT COUNT(*) AS n FROM \`${database}\`.address_spaces`);
    expect((rows as { n: number }[])[0]?.n).toBe(2);
  });

  it('wartet auf den Advisory-Lock und bricht mit Exit-Code 3 ab', async () => {
    const lockName = `ipam_migrate:${database}`.slice(0, 64);
    await admin.query('SELECT GET_LOCK(?, 0)', [lockName]);
    try {
      const result = await migrate(['--lock-timeout', '1']);
      expect(result.code).toBe(MIGRATE_EXIT.LOCK_TIMEOUT);
    } finally {
      await admin.query('SELECT RELEASE_LOCK(?)', [lockName]);
    }
  });

  it('meldet Konfigurationsfehler mit Exit-Code 2', async () => {
    const wrong = new URL(databaseUrl);
    wrong.password = 'falsch';
    expect((await migrate([], { DATABASE_URL: wrong.toString() })).code).toBe(MIGRATE_EXIT.CONFIG);
  });

  it('verweigert die Arbeit, wenn das Schema neuer ist als die App (Exit-Code 4)', async () => {
    await admin.query(
      `INSERT INTO \`${database}\`.__drizzle_migrations (hash, created_at) VALUES ('zukunft', 9999999999999)`,
    );
    try {
      expect((await migrate()).code).toBe(MIGRATE_EXIT.SCHEMA_AHEAD);
      expect((await migrate(['--status'])).code).toBe(MIGRATE_EXIT.SCHEMA_AHEAD);
    } finally {
      await admin.query(`DELETE FROM \`${database}\`.__drizzle_migrations WHERE hash = 'zukunft'`);
    }
  });
});
