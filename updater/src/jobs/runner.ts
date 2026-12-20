/**
 * `ipamctl job-run <jobId>` – Einstieg des Swarm-Jobs `ipam-job-<jobId>`.
 *
 * Liest den vorbereiteten Auftrag, öffnet (bzw. setzt fort) das Journal, führt den Ablauf aus
 * und gibt nach dem abschließenden Ereignis den Job-Lock frei. Bei einer Übergabe (`Handoff`)
 * endet der Prozess ohne Abschluss – der Auslöser startet den Job mit Netzanbindung neu.
 */
import {
  IPAMCTL_EXIT,
  releaseManifestSchema,
  type IpamctlExitCode,
} from '@zorma-ipam/updater-contract';
import { findBackup } from '../backup/backup';
import type { Deps } from '../deps';
import { errorMessage } from '../errors';
import { Journal, type JournalSink } from '../journal';
import { readLock, releaseLock } from '../lock';
import { readCurrent, readPrevious } from '../state';
import { Handoff, JobContext, exitCodeForJournal } from './context';
import { runBackupJob, runInstall, runRestoreJob, runRollback, runUpdate } from './flows';
import { readJobRequest, type JobRequest } from './request';

export type JobRunResult = { exitCode: IpamctlExitCode; handoff: boolean };

function peekVersion(raw: string): string | null {
  try {
    const parsed = releaseManifestSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data.version : null;
  } catch {
    return null;
  }
}

async function versionsFor(
  deps: Deps,
  request: JobRequest,
): Promise<{ from: string | null; to: string | null }> {
  const current = await readCurrent(deps.paths).catch(() => null);
  switch (request.kind) {
    case 'install':
      return { from: null, to: peekVersion(request.manifest) };
    case 'update':
      return { from: current?.version ?? null, to: peekVersion(request.manifest) };
    case 'backup':
      return { from: current?.version ?? null, to: null };
    case 'rollback': {
      const previous = await readPrevious(deps.paths).catch(() => null);
      return { from: current?.version ?? null, to: previous?.version ?? null };
    }
    case 'restore': {
      const meta = await findBackup(deps.paths.backups, request.file).catch(() => null);
      return { from: current?.version ?? null, to: meta?.appVersion ?? null };
    }
  }
}

export async function runJob(
  deps: Deps,
  jobId: string,
  options: { sink?: JournalSink } = {},
): Promise<JobRunResult> {
  const request = await readJobRequest(deps.paths, jobId);
  if (!request) return { exitCode: IPAMCTL_EXIT.USAGE, handoff: false };

  const lock = await readLock(deps.paths).catch(() => null);
  if (!lock || lock.jobId !== jobId) {
    // Ohne eigenen Lock nie etwas verändern.
    return { exitCode: IPAMCTL_EXIT.BUSY, handoff: false };
  }

  const journal = await Journal.open(deps.paths, jobId, { now: deps.now });
  if (options.sink) journal.onEvent(options.sink);
  if (journal.terminal) {
    await releaseLock(deps.paths, jobId);
    return { exitCode: exitCodeForJournal(journal.events), handoff: false };
  }
  if (!journal.started) {
    const versions = await versionsFor(deps, request);
    await journal.append({
      type: 'job.started',
      kind: request.kind,
      fromVersion: versions.from,
      toVersion: versions.to,
      requestedBy: request.requestedBy,
    });
  }

  const ctx = new JobContext(journal, deps, request.kind);
  try {
    switch (request.kind) {
      case 'update':
        await runUpdate(ctx, request);
        break;
      case 'install':
        await runInstall(ctx, request);
        break;
      case 'backup':
        await runBackupJob(ctx, request);
        break;
      case 'rollback':
        await runRollback(ctx, request);
        break;
      case 'restore':
        await runRestoreJob(ctx, request);
        break;
    }
  } catch (error) {
    if (error instanceof Handoff) return { exitCode: IPAMCTL_EXIT.OK, handoff: true };
    if (!journal.terminal)
      await ctx.fail(`Unerwarteter Fehler: ${errorMessage(error)}`, false).catch(() => {});
  }
  if (journal.terminal) await releaseLock(deps.paths, jobId);
  return { exitCode: exitCodeForJournal(journal.events), handoff: false };
}
