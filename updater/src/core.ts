/**
 * Fachlogik hinter der Updater-API (`UpdaterApi` aus dem Vertrag) und `ipamctl status`.
 * Die HTTP-Schicht (server.ts) prüft HMAC und Eingabeschemata; hier wird jede Aktion
 * zusätzlich fachlich geprüft (Manifest, Lock, Rollback-Zulässigkeit, Rate-Limit).
 */
import {
  compareVersions,
  isTerminalEvent,
  type JobAcceptedResponse,
  type JobDetail,
  type JobEventsQuery,
  type JobEventsResponse,
  type ListBackupsResponse,
  type ListJobsResponse,
  type RollbackRequest,
  type StartBackupRequest,
  type StartUpdateRequest,
  type StatusResponse,
  type UpdaterApi,
} from '@zorma-ipam/updater-contract';
import { listBackups } from './backup/backup';
import type { Deps } from './deps';
import { UpdaterError } from './errors';
import { listJobIds, loadJobDetail, readJournalEvents, toSummary } from './journal';
import { startJob } from './jobs/launch';
import { activeLock } from './lock';
import { journalPath, loadStoredRelease, readCurrent, readPrevious } from './state';
import { verifyManifest } from './trust/verify';

export const BACKUP_RATE_LIMIT_MS = 5 * 60 * 1000;
const MAX_JOBS = 50;

export async function rollbackInfo(
  deps: Deps,
): Promise<StatusResponse['rollback'] & { previousVersion: string | null }> {
  const previous = await readPrevious(deps.paths);
  if (!previous) return { available: false, method: null, previousVersion: null };
  const method = previous.rollbackByImages ? 'images' : 'restore';
  let available = (await loadStoredRelease(deps.paths, previous.version)) !== null;
  if (available && method === 'restore') {
    const backups = await listBackups(deps.paths.backups);
    available = previous.backupFile != null && backups.some((b) => b.file === previous.backupFile);
  }
  return { available, method, previousVersion: previous.version };
}

export class UpdaterCore implements UpdaterApi {
  constructor(private readonly deps: Deps) {}

  async status(): Promise<StatusResponse> {
    const { deps } = this;
    const current = await readCurrent(deps.paths);
    const lock = await activeLock(deps.paths, deps.now());
    const currentJob = lock ? await loadJobDetail(deps.paths, lock.jobId) : null;
    let lastJob: JobDetail | null = null;
    for (const id of await listJobIds(deps.paths)) {
      if (id === lock?.jobId) continue;
      const detail = await loadJobDetail(deps.paths, id);
      if (detail && detail.status !== 'running') {
        lastJob = detail;
        break;
      }
    }
    const rollback = await rollbackInfo(deps);
    const lastBackup = (await listBackups(deps.paths.backups))[0];
    return {
      version: current?.version ?? null,
      channel: current?.channel ?? deps.config.channel,
      updaterVersion: deps.updaterVersion,
      state: lock ? 'busy' : 'idle',
      currentJob: currentJob ? toSummary(currentJob) : null,
      lastJob: lastJob ? toSummary(lastJob) : null,
      previousVersion: rollback.previousVersion,
      rollback: { available: rollback.available && !lock, method: rollback.method },
      lastBackupAt: lastBackup?.createdAt ?? null,
    };
  }

  private async assertIdle(): Promise<void> {
    const lock = await activeLock(this.deps.paths, this.deps.now());
    if (lock)
      throw new UpdaterError('busy', `Es läuft bereits ein Job (${lock.jobId})`, {
        jobId: lock.jobId,
      });
  }

  async startUpdate(request: StartUpdateRequest): Promise<JobAcceptedResponse> {
    const { deps } = this;
    if (request.requestedBy.via !== 'web')
      throw new UpdaterError('invalid_request', 'Nur Web-Auslöser über die API');
    const current = await readCurrent(deps.paths);
    if (!current) throw new UpdaterError('invalid_request', 'Keine Installation vorhanden');
    await this.assertIdle();
    const outcome = verifyManifest({
      manifestRaw: request.manifest,
      signature: request.signature,
      keys: await deps.trustedKeys(),
      current,
      dockerVersion: await deps.docker.serverVersion(),
      now: deps.now(),
    });
    if (!outcome.ok) throw new UpdaterError(outcome.code, outcome.message);
    const jobId = await startJob(
      deps,
      {
        kind: 'update',
        requestedBy: request.requestedBy,
        manifest: request.manifest,
        signature: request.signature.trim(),
        createdAt: deps.now().toISOString(),
      },
      outcome.manifest.images.updater,
    );
    return { jobId };
  }

  async listJobs(): Promise<ListJobsResponse> {
    const jobs = [];
    for (const id of (await listJobIds(this.deps.paths)).slice(0, MAX_JOBS)) {
      const detail = await loadJobDetail(this.deps.paths, id);
      if (detail) jobs.push(toSummary(detail));
    }
    return { jobs };
  }

  async getJob(jobId: string): Promise<JobDetail> {
    const detail = await loadJobDetail(this.deps.paths, jobId);
    if (!detail) throw new UpdaterError('not_found', 'Job nicht gefunden');
    return detail;
  }

  async jobEvents(jobId: string, query: Partial<JobEventsQuery> = {}): Promise<JobEventsResponse> {
    const since = query.since ?? 0;
    const waitMs = (query.wait ?? 0) * 1000;
    const file = journalPath(this.deps.paths, jobId);
    const deadline = this.deps.now().getTime() + waitMs;
    for (;;) {
      const { events } = await readJournalEvents(file);
      if (events.length === 0) throw new UpdaterError('not_found', 'Job nicht gefunden');
      const fresh = events.filter((e) => e.seq > since);
      const done = events.some(isTerminalEvent);
      if (fresh.length > 0 || done || this.deps.now().getTime() >= deadline) {
        return {
          events: fresh,
          lastSeq: fresh.at(-1)?.seq ?? Math.min(since, events.at(-1)!.seq),
          done,
        };
      }
      await this.deps.sleep(500);
    }
  }

  async listBackups(): Promise<ListBackupsResponse> {
    return { backups: await listBackups(this.deps.paths.backups) };
  }

  async startBackup(request: StartBackupRequest): Promise<JobAcceptedResponse> {
    const { deps } = this;
    if (request.requestedBy.via !== 'web')
      throw new UpdaterError('invalid_request', 'Nur Web-Auslöser über die API');
    const current = await readCurrent(deps.paths);
    if (!current) throw new UpdaterError('invalid_request', 'Keine Installation vorhanden');
    await this.assertIdle();
    const now = deps.now().getTime();
    for (const id of (await listJobIds(deps.paths)).slice(0, 10)) {
      const detail = await loadJobDetail(deps.paths, id);
      if (detail?.kind === 'backup' && now - Date.parse(detail.startedAt) < BACKUP_RATE_LIMIT_MS) {
        throw new UpdaterError('rate_limited', 'Höchstens ein manuelles Backup alle 5 Minuten');
      }
    }
    const jobId = await startJob(
      deps,
      { kind: 'backup', requestedBy: request.requestedBy, createdAt: deps.now().toISOString() },
      current.images.updater,
    );
    return { jobId };
  }

  async rollback(request: RollbackRequest): Promise<JobAcceptedResponse> {
    const { deps } = this;
    if (request.requestedBy.via !== 'web')
      throw new UpdaterError('invalid_request', 'Nur Web-Auslöser über die API');
    const current = await readCurrent(deps.paths);
    if (!current) throw new UpdaterError('rollback_unavailable', 'Keine Installation vorhanden');
    await this.assertIdle();
    const info = await rollbackInfo(deps);
    if (!info.available || info.previousVersion === null) {
      throw new UpdaterError('rollback_unavailable', 'Kein Rollback auf eine Vorversion möglich');
    }
    if (info.previousVersion !== request.expectedPreviousVersion) {
      throw new UpdaterError('rollback_unavailable', `Vorversion ist ${info.previousVersion}`);
    }
    if (compareVersions(info.previousVersion, current.version) >= 0) {
      throw new UpdaterError(
        'rollback_unavailable',
        'Vorversion ist nicht älter als die installierte Version',
      );
    }
    const jobId = await startJob(
      deps,
      {
        kind: 'rollback',
        requestedBy: request.requestedBy,
        expectedPreviousVersion: request.expectedPreviousVersion,
        createdAt: deps.now().toISOString(),
      },
      current.images.updater,
    );
    return { jobId };
  }
}
