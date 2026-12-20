import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { maintenanceStateSchema } from '@zorma-ipam/updater-contract';
import { MariaDumpTool } from '../../src/backup/tools';
import { createBackup, restoreBackup } from '../../src/backup/backup';
import { buildConfig, type DbConfig } from '../../src/config';
import { MariaDatabase, connectionOptions } from '../../src/db';

const run = promisify(execFile);
const adminUrl = new URL(process.env.TEST_DATABASE_URL ?? 'mysql://root:root@127.0.0.1:3307/');
const suffix = randomBytes(4).toString('hex');
const dbName = `ipam_b6_${suffix}`;
const user = `ipam_b6_${suffix}`;
const password = `pw-${randomBytes(12).toString('hex')}`;
const repoRoot = path.resolve(import.meta.dirname, '../../..');

let admin: mysql.Connection;
let tmp: string;
let dbConfig: DbConfig;

async function hasBinary(bin: string): Promise<boolean> {
  return run(bin, ['--version']).then(
    () => true,
    () => false,
  );
}

beforeAll(async () => {
  admin = await mysql.createConnection({
    host: adminUrl.hostname,
    port: Number(adminUrl.port || 3306),
    user: decodeURIComponent(adminUrl.username),
    password: decodeURIComponent(adminUrl.password),
    multipleStatements: true,
  });
  await admin.query(
    `CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  );
  await admin.query(`CREATE USER '${user}'@'%' IDENTIFIED BY '${password}'`);
  await admin.query(`GRANT ALL PRIVILEGES ON \`${dbName}\`.* TO '${user}'@'%'`);

  const url = new URL(adminUrl.toString());
  url.username = user;
  url.password = password;
  url.pathname = `/${dbName}`;
  await run('node', ['scripts/migrate.mjs'], {
    cwd: repoRoot,
    env: { ...process.env, MIGRATE_DATABASE_URL: url.toString() },
  });

  tmp = await mkdtemp(path.join(os.tmpdir(), 'ipamctl-int-'));
  const pwFile = path.join(tmp, 'pw');
  await writeFile(pwFile, `${password}\n`, { mode: 0o600 });
  dbConfig = buildConfig(tmp, {
    DB_HOST: adminUrl.hostname,
    DB_PORT: adminUrl.port || '3306',
    DB_NAME: dbName,
    DB_MIGRATE_USER: user,
    DB_MIGRATE_PASSWORD_FILE: pwFile,
  }).db;
}, 120_000);

afterAll(async () => {
  await admin?.query(`DROP DATABASE IF EXISTS \`${dbName}\``).catch(() => {});
  await admin?.query(`DROP USER IF EXISTS '${user}'@'%'`).catch(() => {});
  await admin?.end();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

describe('MariaDatabase', () => {
  it('liest die Schema-Meta des Migrationsskripts', async () => {
    const db = await MariaDatabase.connect(await connectionOptions(dbConfig));
    try {
      await db.ping();
      const meta = await db.getSchemaMeta();
      expect(meta?.schemaVersion).toBeGreaterThan(0);
    } finally {
      await db.close();
    }
  });

  it('setzt den Wartungsmodus nach maintenanceStateSchema (idempotent)', async () => {
    const db = await MariaDatabase.connect(await connectionOptions(dbConfig));
    try {
      const on = {
        enabled: true,
        reason: 'update 1.2.0 → 1.3.0',
        since: '2026-12-19T10:15:00.000Z',
        jobId: 'upd-20261219T101500Z-ab12cd',
      };
      await db.setMaintenance(on);
      await db.setMaintenance(on);
      expect(await db.getMaintenance()).toEqual(on);
      const [rows] = await admin.query<mysql.RowDataPacket[]>(
        `SELECT value FROM \`${dbName}\`.system_state WHERE state_key = 'maintenance'`,
      );
      expect(maintenanceStateSchema.parse(JSON.parse(rows[0]!.value as string))).toEqual(on);
      await db.setMaintenance({ enabled: false, reason: null, since: null, jobId: null });
      expect((await db.getMaintenance())?.enabled).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('Audit-Löschlauf: nur mit @ipam_audit_purge, nur alte Einträge, Variable danach zurückgesetzt', async () => {
    await admin.query(
      `INSERT INTO \`${dbName}\`.audit_log (ts, actor_label, actor_type, action, entity_type) VALUES
        (UTC_TIMESTAMP(3) - INTERVAL 400 DAY, 'alt', 'system', 'test.old', 'test'),
        (UTC_TIMESTAMP(3) - INTERVAL 370 DAY, 'alt', 'system', 'test.old', 'test'),
        (UTC_TIMESTAMP(3) - INTERVAL 10 DAY, 'neu', 'system', 'test.new', 'test')`,
    );
    // Ohne Kontextvariable verhindert der Trigger jedes Löschen – auch für den Migrationsbenutzer.
    const direct = await mysql.createConnection(await connectionOptions(dbConfig));
    await expect(direct.query("DELETE FROM audit_log WHERE action = 'test.old'")).rejects.toThrow(
      /audit_immutable/,
    );
    await direct.end();

    const db = await MariaDatabase.connect(await connectionOptions(dbConfig));
    try {
      expect(await db.purgeAudit(365, { batchSize: 1 })).toBe(2);
    } finally {
      await db.close();
    }
    const [rows] = await admin.query<mysql.RowDataPacket[]>(
      `SELECT action FROM \`${dbName}\`.audit_log ORDER BY id`,
    );
    expect(rows.map((r) => r.action)).toEqual(['test.new', 'system.audit.purged']);
    await expect(db.purgeAudit(0)).rejects.toThrow();
  });
});

/** Optional: Verzeichnis mit `mariadb-dump`/`mariadb` (z. B. Wrapper um `docker run mariadb`). */
const binDir = process.env.IPAM_TEST_MARIADB_BIN_DIR;
const bins = binDir
  ? { dump: path.join(binDir, 'mariadb-dump'), client: path.join(binDir, 'mariadb') }
  : { dump: 'mariadb-dump', client: 'mariadb' };

describe.runIf(await hasBinary(bins.dump))('MariaDumpTool (benötigt mariadb-client)', () => {
  it('Dump → zstd → Restore stellt den Stand wieder her', async () => {
    const tool = new MariaDumpTool(dbConfig, bins);
    const dir = path.join(tmp, 'backups');
    await mkdir(dir);
    await admin.query(
      `INSERT INTO \`${dbName}\`.system_state (state_key, value) VALUES ('b6_marker', '"vorher"')`,
    );
    const meta = await createBackup({
      dir,
      kind: 'manual',
      tool,
      appVersion: '1.2.0',
      schemaVersion: 2,
    });
    await admin.query(
      `UPDATE \`${dbName}\`.system_state SET value = '"nachher"' WHERE state_key = 'b6_marker'`,
    );
    await admin.query(`CREATE TABLE \`${dbName}\`.leftover (id int)`);
    await restoreBackup({ dir, meta, tool });
    const [tables] = await admin.query<mysql.RowDataPacket[]>(
      `SHOW TABLES FROM \`${dbName}\` LIKE 'leftover'`,
    );
    expect(tables).toHaveLength(0);
    const [marker] = await admin.query<mysql.RowDataPacket[]>(
      `SELECT value FROM \`${dbName}\`.system_state WHERE state_key = 'b6_marker'`,
    );
    expect(marker[0]!.value).toBe('"vorher"');
    // Trigger sind mitgesichert: Audit-Log bleibt unveränderlich.
    await expect(admin.query(`DELETE FROM \`${dbName}\`.audit_log`)).rejects.toThrow(
      /audit_immutable/,
    );
  });
});
