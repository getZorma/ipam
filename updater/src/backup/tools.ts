/**
 * Echte Werkzeuge für Backup/Restore: `mariadb-dump`, `mariadb` und `age` (im Updater-Image).
 * Zugangsdaten gehen über eine temporäre Optionsdatei (0600) – nie über Argumente oder
 * Umgebungsvariablen, die in `ps` sichtbar wären.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import mysql from 'mysql2/promise';
import { readSecretFile, type DbConfig } from '../config';
import { redact } from '../redact';
import type { DumpTool, Encryptor } from './backup';

function optionValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

async function withOptionFile<T>(
  db: DbConfig,
  fn: (file: string, password: string) => Promise<T>,
): Promise<T> {
  const password = await readSecretFile(db.passwordFile, 'DB-Passwort');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ipamctl-'));
  const file = path.join(dir, 'client.cnf');
  try {
    await writeFile(
      file,
      [
        '[client]',
        `host=${optionValue(db.host)}`,
        `port=${db.port}`,
        `user=${optionValue(db.user)}`,
        `password=${optionValue(password)}`,
        'default-character-set=utf8mb4',
        '',
      ].join('\n'),
      { mode: 0o600 },
    );
    return await fn(file, password);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function waitForExit(child: ReturnType<typeof spawn>, name: string): Promise<void> {
  let stderr = '';
  child.stderr?.setEncoding('utf8').on('data', (c: string) => {
    if (stderr.length < 16_384) stderr += c;
  });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(
            redact(
              `${name} beendet mit Exit ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`,
            ),
          ),
        );
    });
  });
}

export const DUMP_ARGS = [
  '--single-transaction',
  '--routines',
  '--triggers',
  '--hex-blob',
  '--no-tablespaces',
  '--default-character-set=utf8mb4',
] as const;

export class MariaDumpTool implements DumpTool {
  constructor(
    private readonly db: DbConfig,
    private readonly bins = { dump: 'mariadb-dump', client: 'mariadb' },
  ) {}

  dump(): { stream: Readable; done: Promise<void> } {
    // Der Prozess startet erst, wenn die Optionsdatei geschrieben ist – der Strom wird
    // deshalb über ein PassThrough-Objekt bereitgestellt.
    const out = new PassThrough();
    const done = withOptionFile(this.db, async (file) => {
      const child = spawn(
        this.bins.dump,
        [`--defaults-extra-file=${file}`, ...DUMP_ARGS, this.db.name],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: false,
        },
      );
      child.stdout!.pipe(out);
      await waitForExit(child, 'mariadb-dump');
    }).catch((error: unknown) => {
      out.destroy(error as Error);
      throw error;
    });
    return { stream: out, done };
  }

  async restore(sql: Readable): Promise<void> {
    await withOptionFile(this.db, async (file, password) => {
      // Datenbank leeren: Ein fehlgeschlagenes Update kann Tabellen hinterlassen, die im Dump
      // nicht vorkommen. `ipam_migrate` hat CREATE/DROP auf seine Datenbank; Grants bleiben.
      const conn = await mysql.createConnection({
        host: this.db.host,
        port: this.db.port,
        user: this.db.user,
        password,
        charset: 'utf8mb4',
      });
      try {
        const name = this.db.name.replace(/`/g, '');
        await conn.query(`DROP DATABASE IF EXISTS \`${name}\``);
        await conn.query(
          `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
        );
      } finally {
        await conn.end().catch(() => {});
      }
      const child = spawn(
        this.bins.client,
        [`--defaults-extra-file=${file}`, '--binary-mode', `--database=${this.db.name}`],
        {
          stdio: ['pipe', 'ignore', 'pipe'],
          shell: false,
        },
      );
      const exit = waitForExit(child, 'mariadb');
      sql.pipe(child.stdin!);
      child.stdin!.on('error', () => {});
      await exit;
    });
  }
}

export class AgeEncryptor implements Encryptor {
  constructor(private readonly bin = 'age') {}

  private run(args: string[]) {
    const child = spawn(this.bin, args, { stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    return { input: child.stdin!, output: child.stdout!, done: waitForExit(child, 'age') };
  }

  encrypt(recipients: readonly string[]) {
    const args: string[] = [];
    for (const r of recipients) {
      if (!/^age1[02-9ac-hj-np-z]{58}$/.test(r)) throw new Error('Ungültiger age-Empfänger');
      args.push('--recipient', r);
    }
    return this.run(args);
  }

  decrypt(identityFile: string) {
    if (!path.isAbsolute(identityFile))
      throw new Error('Schlüsseldatei braucht einen absoluten Pfad');
    return this.run(['--decrypt', '--identity', identityFile]);
  }
}
