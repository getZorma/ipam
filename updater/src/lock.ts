/**
 * Job-Lock `state/job.lock` – ein Job zur Zeit (Exit-Code BUSY, API 409 `busy`).
 *
 * Der Lock gehört dem **Job**, nicht dem Prozess: Er wird beim Vorbereiten angelegt
 * (`O_EXCL`), überdauert Neustarts des Job-Containers und wird erst nach dem abschließenden
 * Journal-Ereignis freigegeben. Ein Lock, dessen Journal bereits abgeschlossen ist, gilt als
 * verwaist und wird entfernt.
 */
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { JOB_KINDS, isTerminalEvent, jobIdSchema } from '@zorma-ipam/updater-contract';
import { writeJsonAtomic } from './fsutil';
import { UpdaterError } from './errors';
import { readJournalEvents } from './journal';
import { journalPath, type Paths } from './state';

export const lockSchema = z.object({
  jobId: jobIdSchema,
  kind: z.enum(JOB_KINDS),
  createdAt: z.iso.datetime(),
  /** Anzahl der (Neu-)Starts des Swarm-Jobs – begrenzt die automatische Wiederaufnahme. */
  launches: z.number().int().nonnegative().default(0),
  /** Updater-Image des Swarm-Jobs (für Neustarts). */
  image: z.string().nullable().default(null),
});
export type JobLock = z.infer<typeof lockSchema>;

/** Ohne Journal gilt ein Lock nach dieser Zeit als verwaist (Absturz vor dem Job-Start). */
const ORPHAN_WITHOUT_JOURNAL_MS = 10 * 60 * 1000;

export async function readLock(paths: Paths): Promise<JobLock | null> {
  try {
    return lockSchema.parse(JSON.parse(await readFile(paths.lock, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    // Unlesbarer Lock: lieber „busy“ als zwei Jobs gleichzeitig.
    throw new UpdaterError('busy', 'Job-Lock ist unlesbar – bitte state/job.lock prüfen');
  }
}

async function isStale(paths: Paths, lock: JobLock, now: Date): Promise<boolean> {
  const { events } = await readJournalEvents(journalPath(paths, lock.jobId));
  if (events.some(isTerminalEvent)) return true;
  if (events.length === 0)
    return now.getTime() - Date.parse(lock.createdAt) > ORPHAN_WITHOUT_JOURNAL_MS;
  return false;
}

/** Aktiver Lock (verwaiste werden dabei entfernt) oder `null`. */
export async function activeLock(paths: Paths, now = new Date()): Promise<JobLock | null> {
  const lock = await readLock(paths);
  if (!lock) return null;
  if (await isStale(paths, lock, now)) {
    await rm(paths.lock, { force: true });
    return null;
  }
  return lock;
}

export async function acquireLock(
  paths: Paths,
  lock: Omit<JobLock, 'launches' | 'image'> & { launches?: number; image?: string | null },
  now = new Date(),
): Promise<JobLock> {
  await mkdir(path.dirname(paths.lock), { recursive: true });
  const value = lockSchema.parse({ launches: 0, image: null, ...lock });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(paths.lock, 'wx', 0o640);
      try {
        await handle.writeFile(`${JSON.stringify(value)}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = await activeLock(paths, now);
      if (existing) {
        throw new UpdaterError('busy', `Es läuft bereits ein Job (${existing.jobId})`, {
          jobId: existing.jobId,
        });
      }
    }
  }
  throw new UpdaterError('busy', 'Job-Lock konnte nicht angelegt werden');
}

export async function updateLock(
  paths: Paths,
  jobId: string,
  patch: Partial<Pick<JobLock, 'launches' | 'image'>>,
): Promise<JobLock> {
  const lock = await readLock(paths);
  if (!lock || lock.jobId !== jobId)
    throw new UpdaterError('busy', `Lock gehört nicht zu ${jobId}`);
  const next = { ...lock, ...patch };
  await writeJsonAtomic(paths.lock, next);
  return next;
}

/** Gibt den Lock frei – nur, wenn er zu diesem Job gehört. */
export async function releaseLock(paths: Paths, jobId: string): Promise<void> {
  const lock = await readLock(paths).catch(() => null);
  if (lock?.jobId === jobId) await rm(paths.lock, { force: true });
}
