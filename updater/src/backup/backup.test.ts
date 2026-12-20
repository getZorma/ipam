import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Transform } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import zlib from 'node:zlib';
import type { BackupMeta } from '@zorma-ipam/updater-contract';
import { FakeDbState, FakeDumpTool } from '../testing/fakes';
import {
  createBackup,
  listBackups,
  metaFileFor,
  restoreBackup,
  selectForDeletion,
  verifyBackup,
  withBackupLock,
  type Encryptor,
} from './backup';

let dir: string;
let db: FakeDbState;
let tool: FakeDumpTool;
const now = new Date('2026-12-19T10:15:00Z');

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'ipamctl-backup-'));
  db = new FakeDbState();
  tool = new FakeDumpTool(db);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** „Verschlüsselung“ für Tests: XOR – nur um den Datenpfad zu prüfen. */
class XorEncryptor implements Encryptor {
  recipients: readonly string[] = [];
  private xor() {
    const input = new PassThrough();
    const output = input.pipe(
      new Transform({
        transform(chunk: Buffer, _e, cb) {
          cb(null, Buffer.from(chunk.map((b) => b ^ 0x5a)));
        },
      }),
    );
    return { input, output, done: new Promise<void>((r) => output.on('end', () => r())) };
  }
  encrypt(recipients: readonly string[]) {
    this.recipients = recipients;
    return this.xor();
  }
  decrypt() {
    return this.xor();
  }
}

const AGE = `age1${'q'.repeat(58)}`;

describe('createBackup', () => {
  it('schreibt zstd-Dump, Prüfsumme und Metadaten', async () => {
    const meta = await createBackup({
      dir,
      kind: 'pre_update',
      tool,
      appVersion: '1.2.0',
      schemaVersion: 2,
      fromVersion: '1.2.0',
      toVersion: '1.3.0',
      jobId: 'upd-20261219T101500Z-ab12cd',
      now,
    });
    expect(meta).toMatchObject({
      file: 'pre-update-1.2.0-1.3.0-20261219T101500Z.sql.zst',
      kind: 'pre_update',
      encrypted: false,
      appVersion: '1.2.0',
      schemaVersion: 2,
    });
    const files = (await readdir(dir)).sort();
    expect(files).toEqual([
      'pre-update-1.2.0-1.3.0-20261219T101500Z.meta.json',
      'pre-update-1.2.0-1.3.0-20261219T101500Z.sql.zst',
    ]);
    const sql = zlib.zstdDecompressSync(await readFile(path.join(dir, meta.file))).toString('utf8');
    expect(sql).toContain('INSERT INTO t VALUES (1)');
    expect(JSON.parse(await readFile(path.join(dir, metaFileFor(meta.file)), 'utf8'))).toEqual(
      meta,
    );
    await expect(verifyBackup(dir, meta)).resolves.toBeUndefined();
  });

  it('verwirft unvollständige Dumps (ohne Abschlusszeile) und hinterlässt keine Datei', async () => {
    tool.truncate = true;
    await expect(
      createBackup({ dir, kind: 'manual', tool, appVersion: '1.2.0', schemaVersion: 2, now }),
    ).rejects.toThrow(/unvollständig/);
    expect(await readdir(dir)).toEqual([]);
  });

  it('räumt die .partial-Datei bei Dump-Fehlern weg', async () => {
    tool.dump = () => {
      const stream = new PassThrough();
      setTimeout(() => stream.destroy(new Error('mariadb-dump Exit 2')), 5);
      return { stream, done: Promise.reject(new Error('mariadb-dump Exit 2')) };
    };
    await expect(
      createBackup({ dir, kind: 'manual', tool, appVersion: '1.2.0', schemaVersion: 2, now }),
    ).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  it('verschlüsselt geplante/manuelle Backups mit age, Pre-Update-Backups nicht', async () => {
    const enc = new XorEncryptor();
    const manual = await createBackup({
      dir,
      kind: 'manual',
      tool,
      appVersion: '1.2.0',
      schemaVersion: 2,
      ageRecipients: [AGE],
      encryptor: enc,
      now,
    });
    expect(manual.file).toMatch(/\.sql\.zst\.age$/);
    expect(manual.encrypted).toBe(true);
    expect(enc.recipients).toEqual([AGE]);
    const pre = await createBackup({
      dir,
      kind: 'pre_update',
      tool,
      appVersion: '1.2.0',
      schemaVersion: 2,
      ageRecipients: [AGE],
      encryptor: enc,
      now,
    });
    expect(pre.encrypted).toBe(false);

    // Restore eines verschlüsselten Backups braucht die Schlüsseldatei.
    await expect(restoreBackup({ dir, meta: manual, tool, encryptor: enc })).rejects.toThrow(
      /identity/,
    );
    await restoreBackup({
      dir,
      meta: manual,
      tool,
      encryptor: enc,
      identityFile: '/run/secrets/age',
    });
    expect(tool.restores.at(-1)).toContain('INSERT INTO t VALUES (1)');
  });

  it('vergibt eindeutige Namen bei mehreren Backups in derselben Sekunde', async () => {
    const a = await createBackup({
      dir,
      kind: 'manual',
      tool,
      appVersion: '1.2.0',
      schemaVersion: 2,
      now,
    });
    const b = await createBackup({
      dir,
      kind: 'manual',
      tool,
      appVersion: '1.2.0',
      schemaVersion: 2,
      now,
    });
    expect(a.file).not.toBe(b.file);
    expect(await listBackups(dir)).toHaveLength(2);
  });
});

describe('restoreBackup', () => {
  it('prüft die Prüfsumme vor dem Einspielen', async () => {
    const meta = await createBackup({
      dir,
      kind: 'manual',
      tool,
      appVersion: '1.2.0',
      schemaVersion: 2,
      now,
    });
    const file = path.join(dir, meta.file);
    const bytes = await readFile(file);
    bytes[bytes.length - 1] ^= 0xff;
    await writeFile(file, bytes);
    await expect(restoreBackup({ dir, meta, tool })).rejects.toThrow(/Prüfsumme/);
    expect(tool.restores).toHaveLength(0);
  });
});

describe('Aufbewahrung', () => {
  function meta(kind: BackupMeta['kind'], createdAt: string, i = 0): BackupMeta {
    return {
      file: `${kind}-${createdAt.replace(/\D/g, '')}-${i}.sql.zst`,
      kind,
      createdAt,
      appVersion: '1.2.0',
      schemaVersion: 2,
      sizeBytes: 1,
      sha256: 'a'.repeat(64),
      encrypted: false,
      fromVersion: null,
      toVersion: null,
      jobId: null,
    };
  }

  it('behält je Tag das neueste (daily) und je Woche das neueste (weekly)', () => {
    const metas: BackupMeta[] = [];
    for (let d = 1; d <= 30; d++) {
      const day = String(d).padStart(2, '0');
      metas.push(
        meta('scheduled', `2026-11-${day}T02:00:00.000Z`),
        meta('scheduled', `2026-11-${day}T14:00:00.000Z`, 1),
      );
    }
    const doomed = selectForDeletion(metas, {
      daily: 7,
      weekly: 4,
      manual: 10,
      preUpdate: 5,
      safety: 3,
    });
    const kept = metas.filter((m) => !doomed.includes(m));
    // 7 Tage (je das 14-Uhr-Backup) + bis zu 4 Wochen-Backups, teils identisch mit den Tagen.
    expect(kept.length).toBeGreaterThanOrEqual(7);
    expect(kept.length).toBeLessThanOrEqual(11);
    expect(kept.filter((m) => m.createdAt >= '2026-11-24')).toHaveLength(7);
    expect(kept.every((m) => m.createdAt.endsWith('T14:00:00.000Z'))).toBe(true);
  });

  it('schützt Pre-Update-Backups, die ein Rollback braucht', () => {
    const metas = Array.from({ length: 8 }, (_, i) =>
      meta('pre_update', `2026-11-${String(i + 1).padStart(2, '0')}T02:00:00.000Z`),
    );
    const oldest = metas[0]!.file;
    const doomed = selectForDeletion(
      metas,
      { daily: 0, weekly: 0, manual: 10, preUpdate: 5, safety: 3 },
      new Set([oldest]),
    );
    expect(doomed.map((m) => m.file)).not.toContain(oldest);
    expect(doomed).toHaveLength(2);
  });
});

describe('withBackupLock', () => {
  it('serialisiert und lässt denselben Besitzer nach einem Absturz übernehmen', async () => {
    await writeFile(
      path.join(dir, '.backup.lock'),
      JSON.stringify({ owner: 'upd-1', at: now.toISOString() }),
    );
    await expect(withBackupLock(dir, 'upd-1', async () => 'ok')).resolves.toBe('ok');
    expect(await readdir(dir)).toEqual([]);
  });
});
