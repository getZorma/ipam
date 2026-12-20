/**
 * Backups (Plan B §3.8): `mariadb-dump --single-transaction --routines --triggers` → zstd
 * (→ age) → `backups/<stem>.sql.zst[.age]` + `<stem>.meta.json` (`backupMetaSchema`).
 *
 * - Geschrieben wird nach `*.partial` und erst nach `fsync` umbenannt – ein abgebrochener
 *   Lauf hinterlässt nie ein scheinbar gültiges Backup.
 * - Prüfsumme SHA-256 über die geschriebene Datei; Verifikation liest die Datei erneut und
 *   prüft bei unverschlüsselten Dumps zusätzlich das Dump-Ende (`-- Dump completed`).
 * - Verschlüsselung (`BACKUP_AGE_RECIPIENTS`) gilt für geplante und manuelle Backups.
 *   Pre-Update- und Sicherheits-Backups bleiben unverschlüsselt, weil das automatische
 *   Restore sie ohne privaten Schlüssel einspielen können muss.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough, Transform, type Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { backupMetaSchema, type BackupMeta } from '@zorma-ipam/updater-contract';
import { compactTimestamp, writeJsonAtomic } from '../fsutil';

export type BackupKind = BackupMeta['kind'];

/** Quelle und Ziel eines SQL-Dumps (echte Implementierung: mariadb-dump/mariadb). */
export interface DumpTool {
  /** Startet den Dump; `done` wird nach erfolgreichem Prozessende erfüllt. */
  dump(): { stream: Readable; done: Promise<void> };
  /** Legt die Datenbank neu an und spielt den SQL-Strom ein. */
  restore(sql: Readable): Promise<void>;
}

/** Ver-/Entschlüsselung als Strom (echte Implementierung: `age`). */
export interface Encryptor {
  encrypt(recipients: readonly string[]): {
    input: Writable;
    output: Readable;
    done: Promise<void>;
  };
  decrypt(identityFile: string): { input: Writable; output: Readable; done: Promise<void> };
}

export const DUMP_TRAILER = '-- Dump completed';

export function backupStem(
  kind: BackupKind,
  now: Date,
  versions: { from?: string | null; to?: string | null } = {},
): string {
  const ts = compactTimestamp(now);
  switch (kind) {
    case 'pre_update':
      return `pre-update-${versions.from ?? 'none'}-${versions.to ?? 'none'}-${ts}`;
    default:
      return `${kind}-${ts}`;
  }
}

export function metaFileFor(file: string): string {
  return `${file.replace(/\.sql\.zst(\.age)?$/, '')}.meta.json`;
}

export interface CreateBackupOptions {
  dir: string;
  kind: BackupKind;
  tool: DumpTool;
  appVersion: string;
  schemaVersion: number;
  fromVersion?: string | null;
  toVersion?: string | null;
  jobId?: string | null;
  ageRecipients?: readonly string[];
  encryptor?: Encryptor;
  now?: Date;
}

function tap(onChunk: (chunk: Buffer) => void): Transform {
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      onChunk(chunk);
      cb(null, chunk);
    },
  });
}

async function uniqueStem(dir: string, stem: string): Promise<string> {
  const files = new Set(await readdir(dir).catch(() => [] as string[]));
  if (!files.has(`${stem}.meta.json`)) return stem;
  for (let i = 2; ; i++) if (!files.has(`${stem}-${i}.meta.json`)) return `${stem}-${i}`;
}

export async function createBackup(options: CreateBackupOptions): Promise<BackupMeta> {
  const now = options.now ?? new Date();
  const recipients = options.ageRecipients ?? [];
  const encrypt =
    recipients.length > 0 && (options.kind === 'scheduled' || options.kind === 'manual');
  if (encrypt && !options.encryptor)
    throw new Error('Verschlüsselung angefordert, aber kein age verfügbar');

  const stem = await uniqueStem(
    options.dir,
    backupStem(options.kind, now, { from: options.fromVersion, to: options.toVersion }),
  );
  const file = `${stem}.sql.zst${encrypt ? '.age' : ''}`;
  const target = path.join(options.dir, file);
  const partial = `${target}.partial`;

  const hash = createHash('sha256');
  let size = 0;
  const { stream: dumpStream, done: dumpDone } = options.tool.dump();
  const compress = zlib.createZstdCompress({
    params: { [zlib.constants.ZSTD_c_compressionLevel]: 9 },
  });
  const out = createWriteStream(partial, { mode: 0o600 });
  const counter = tap((chunk) => {
    hash.update(chunk);
    size += chunk.length;
  });

  try {
    if (encrypt) {
      const age = options.encryptor!.encrypt(recipients);
      await Promise.all([
        pipeline(dumpStream, compress, age.input),
        pipeline(age.output, counter, out),
        dumpDone,
        age.done,
      ]);
    } else {
      await Promise.all([pipeline(dumpStream, compress, counter, out), dumpDone]);
    }
    const handle = await open(partial, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(partial, target);
  } catch (error) {
    dumpStream.destroy();
    await rm(partial, { force: true });
    throw error;
  }

  const meta = backupMetaSchema.parse({
    file,
    kind: options.kind,
    createdAt: now.toISOString(),
    appVersion: options.appVersion,
    schemaVersion: options.schemaVersion,
    sizeBytes: size,
    sha256: hash.digest('hex'),
    encrypted: encrypt,
    fromVersion: options.fromVersion ?? null,
    toVersion: options.toVersion ?? null,
    jobId: options.jobId ?? null,
  });
  try {
    await verifyBackup(options.dir, meta);
  } catch (error) {
    await rm(target, { force: true });
    throw error;
  }
  await writeJsonAtomic(path.join(options.dir, metaFileFor(file)), meta, 0o600);
  return meta;
}

export async function fileSha256(file: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  await pipeline(
    createReadStream(file),
    new Transform({
      transform(chunk: Buffer, _e, cb) {
        hash.update(chunk);
        size += chunk.length;
        cb();
      },
    }),
  );
  return { sha256: hash.digest('hex'), size };
}

/** Prüfsumme und (unverschlüsselt) Vollständigkeit des Dumps. Wirft bei Abweichung. */
export async function verifyBackup(dir: string, meta: BackupMeta): Promise<void> {
  const file = path.join(dir, meta.file);
  const { sha256, size } = await fileSha256(file);
  if (sha256 !== meta.sha256 || size !== meta.sizeBytes) {
    throw new Error(`Prüfsumme von ${meta.file} stimmt nicht`);
  }
  if (meta.encrypted) return;
  let tail = '';
  await pipeline(
    createReadStream(file),
    zlib.createZstdDecompress(),
    new Transform({
      transform(chunk: Buffer, _e, cb) {
        tail = (tail + chunk.toString('utf8')).slice(-4096);
        cb();
      },
    }),
  );
  if (!tail.includes(DUMP_TRAILER)) throw new Error(`Dump ${meta.file} ist unvollständig`);
}

/** Restore: Prüfsumme → (Entschlüsseln) → Dekomprimieren → Einspielen. */
export async function restoreBackup(options: {
  dir: string;
  meta: BackupMeta;
  tool: DumpTool;
  encryptor?: Encryptor;
  identityFile?: string;
}): Promise<void> {
  const { dir, meta } = options;
  await verifyBackup(dir, meta);
  const source = createReadStream(path.join(dir, meta.file));
  const sql = new PassThrough();
  const decompress = zlib.createZstdDecompress();
  let feeding: Promise<unknown>;
  if (meta.encrypted) {
    if (!options.encryptor || !options.identityFile) {
      throw new Error(`${meta.file} ist verschlüsselt – Schlüsseldatei (--identity) erforderlich`);
    }
    const age = options.encryptor.decrypt(options.identityFile);
    feeding = Promise.all([
      pipeline(source, age.input),
      pipeline(age.output, decompress, sql),
      age.done,
    ]);
  } else {
    feeding = pipeline(source, decompress, sql);
  }
  await Promise.all([feeding, options.tool.restore(sql)]);
}

// --- Liste und Aufbewahrung ------------------------------------------------------------

export async function listBackups(dir: string): Promise<BackupMeta[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const metas: BackupMeta[] = [];
  for (const name of entries.filter((e) => e.endsWith('.meta.json'))) {
    try {
      const meta = backupMetaSchema.parse(JSON.parse(await readFile(path.join(dir, name), 'utf8')));
      await stat(path.join(dir, meta.file));
      metas.push(meta);
    } catch {
      // Unvollständige oder fremde Dateien ignorieren.
    }
  }
  return metas.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function findBackup(dir: string, file: string): Promise<BackupMeta | null> {
  if (!/^[A-Za-z0-9._-]+$/.test(file) || file.startsWith('.')) return null;
  return (
    (await listBackups(dir)).find((m) => m.file === file || metaFileFor(m.file) === file) ?? null
  );
}

export interface RetentionPolicy {
  daily: number;
  weekly: number;
  manual: number;
  preUpdate: number;
  safety: number;
}

export const DEFAULT_RETENTION: Omit<RetentionPolicy, 'daily' | 'weekly'> = {
  manual: 10,
  preUpdate: 5,
  safety: 3,
};

function isoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${week}`;
}

/** Dateien, die nach der Aufbewahrungsregel gelöscht werden (neueste zuerst sortierte Eingabe). */
export function selectForDeletion(
  metas: readonly BackupMeta[],
  policy: RetentionPolicy,
  protectedFiles: ReadonlySet<string> = new Set(),
): BackupMeta[] {
  const sorted = [...metas].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const keep = new Set<string>();

  const scheduled = sorted.filter((m) => m.kind === 'scheduled');
  const days = new Set<string>();
  const weeks = new Set<string>();
  for (const m of scheduled) {
    const day = m.createdAt.slice(0, 10);
    if (!days.has(day) && days.size < policy.daily) {
      days.add(day);
      keep.add(m.file);
    }
    const week = isoWeek(new Date(m.createdAt));
    if (!weeks.has(week) && weeks.size < policy.weekly) {
      weeks.add(week);
      keep.add(m.file);
    }
  }
  const keepNewest = (kind: BackupKind, n: number) =>
    sorted
      .filter((m) => m.kind === kind)
      .slice(0, n)
      .forEach((m) => keep.add(m.file));
  keepNewest('manual', policy.manual);
  keepNewest('pre_update', policy.preUpdate);
  keepNewest('safety', policy.safety);

  return sorted.filter((m) => !keep.has(m.file) && !protectedFiles.has(m.file));
}

export async function applyRetention(
  dir: string,
  policy: RetentionPolicy,
  protectedFiles: ReadonlySet<string> = new Set(),
  onlyKinds: readonly BackupKind[] | null = null,
): Promise<string[]> {
  const doomed = selectForDeletion(await listBackups(dir), policy, protectedFiles).filter(
    (m) => !onlyKinds || onlyKinds.includes(m.kind),
  );
  for (const m of doomed) {
    await rm(path.join(dir, m.file), { force: true });
    await rm(path.join(dir, metaFileFor(m.file)), { force: true });
  }
  return doomed.map((m) => m.file);
}

// --- Backup-Lock (Scheduler, Jobs) -------------------------------------------------------

const BACKUP_LOCK = '.backup.lock';
const BACKUP_LOCK_STALE_MS = 6 * 60 * 60 * 1000;

/**
 * Verhindert parallele Dumps/Restores (Scheduler-Dienst und Jobs teilen sich `backups/`).
 *
 * Jeder Lock trägt ein zufälliges Token. Entfernt wird ein Lock nie per „prüfen, dann löschen“
 * am festen Pfad, sondern nur über {@link removeLockIfUnchanged}: atomar wegbenennen, Inhalt
 * vergleichen, bei Abweichung zurücklegen. So können zwei Bewerber einen verwaisten Lock nicht
 * beide übernehmen, und ein Besitzer löscht beim Freigeben nie den Lock eines anderen.
 */
export async function withBackupLock<T>(
  dir: string,
  owner: string,
  fn: () => Promise<T>,
  options: { staleMs?: number; retryMs?: number; maxAttempts?: number } = {},
): Promise<T> {
  const staleMs = options.staleMs ?? BACKUP_LOCK_STALE_MS;
  const retryMs = options.retryMs ?? 5000;
  const maxAttempts = options.maxAttempts ?? 60;
  const file = path.join(dir, BACKUP_LOCK);
  const mine = JSON.stringify({
    owner,
    at: new Date().toISOString(),
    token: randomBytes(16).toString('hex'),
  });
  for (let attempt = 0; ; attempt++) {
    try {
      const handle = await open(file, 'wx', 0o600);
      try {
        await handle.writeFile(mine);
      } finally {
        await handle.close();
      }
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const seen = await readFile(file, 'utf8').catch(() => null);
      if (seen === null) continue; // gerade freigegeben
      if (isTakeoverAllowed(seen, owner, staleMs)) {
        await removeLockIfUnchanged(file, seen);
        continue;
      }
      if (attempt >= maxAttempts) throw new Error('Ein anderes Backup bzw. Restore läuft gerade');
      await new Promise((r) => setTimeout(r, retryMs));
    }
  }
  try {
    return await fn();
  } finally {
    await removeLockIfUnchanged(file, mine);
  }
}

/**
 * Derselbe Besitzer (Job nach einem Absturz) oder ein verwaister Lock darf übernommen werden.
 * Das Alter kommt aus dem gelesenen Inhalt, nicht aus einem zweiten Dateizugriff. Ein leerer
 * oder unlesbarer Inhalt (Besitzer schreibt gerade) gilt als frisch.
 */
function isTakeoverAllowed(content: string, owner: string, staleMs: number): boolean {
  let parsed: { owner?: unknown; at?: unknown };
  try {
    parsed = JSON.parse(content) as { owner?: unknown; at?: unknown };
  } catch {
    return false;
  }
  if (parsed.owner === owner) return true;
  const at = typeof parsed.at === 'string' ? Date.parse(parsed.at) : Number.NaN;
  return Number.isFinite(at) && Date.now() - at > staleMs;
}

/**
 * Entfernt den Lock nur, wenn er noch genau `expected` enthält. Der Lock wird atomar auf einen
 * eindeutigen Namen umbenannt; passt der Inhalt dort nicht (ein anderer hat inzwischen neu
 * gesperrt), wird er per `link` zurückgelegt – `link` überschreibt nie einen neueren Lock.
 */
async function removeLockIfUnchanged(file: string, expected: string): Promise<void> {
  const parked = `${file}.${randomBytes(8).toString('hex')}`;
  try {
    await rename(file, parked);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  try {
    const actual = await readFile(parked, 'utf8');
    if (actual !== expected) {
      await link(parked, file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
      });
    }
  } finally {
    await rm(parked, { force: true });
  }
}
