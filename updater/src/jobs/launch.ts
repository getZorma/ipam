/**
 * Auslöser-Seite eines Jobs (CLI und Updater-API):
 *
 * 1. `prepareJob()` – Job-ID vergeben, Lock anlegen (`busy` ⇒ Abbruch), Auftrag schreiben.
 * 2. `launchJobService()` – Swarm-Job `ipam-job-<jobId>` außerhalb des Stacks anlegen
 *    (`replicated-job`, Updater-Image per Digest, Socket, `state/`, `backups/`, `config/` ro,
 *    DB-Secret, vorhandene Stack-Netze).
 * 3. `superviseJob()` – prüft einen laufenden Job: Ist der Job-Container beendet, das Journal
 *    aber nicht abgeschlossen (Absturz oder Übergabe), wird er neu gestartet und setzt über das
 *    Journal fort. Nach zu vielen Starts wird der Job als fehlgeschlagen abgeschlossen.
 */
import { randomInt } from 'node:crypto';
import {
  JOB_SERVICE_PREFIX,
  isTerminalEvent,
  type JobStep,
  type JournalEvent,
} from '@zorma-ipam/updater-contract';
import type { Deps } from '../deps';
import { errorMessage } from '../errors';
import { compactTimestamp } from '../fsutil';
import { appendToJournal, readJournalEvents } from '../journal';
import { acquireLock, readLock, releaseLock, updateLock } from '../lock';
import { journalPath } from '../state';
import { exitCodeForJournal } from './context';
import { JOB_ID_PREFIX, writeJobRequest, type JobRequest } from './request';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const MAX_LAUNCHES = 4;

/** Schritte, nach deren Beginn ein abgebrochener Job nicht mehr „sauber“ ist. */
const MUTATING_STEPS: readonly JobStep[] = [
  'maintenance_on',
  'backup',
  'migrate',
  'deploy',
  'start_db',
  'scale_down',
  'restore_db',
  'redeploy_previous',
  'finalize',
];

export function newJobId(kind: JobRequest['kind'], now: Date): string {
  let suffix = '';
  for (let i = 0; i < 6; i++) suffix += ALPHABET[randomInt(ALPHABET.length)];
  return `${JOB_ID_PREFIX[kind]}-${compactTimestamp(now)}-${suffix}`;
}

export function jobServiceName(jobId: string): string {
  return `${JOB_SERVICE_PREFIX}${jobId}`;
}

export async function prepareJob(
  deps: Deps,
  request: JobRequest,
  image: string | null,
): Promise<string> {
  const now = deps.now();
  const jobId = newJobId(request.kind, now);
  await acquireLock(
    deps.paths,
    { jobId, kind: request.kind, createdAt: now.toISOString(), image },
    now,
  );
  try {
    await writeJobRequest(deps.paths, jobId, request);
  } catch (error) {
    await releaseLock(deps.paths, jobId);
    throw error;
  }
  return jobId;
}

export async function launchJobService(deps: Deps, jobId: string): Promise<void> {
  const lock = await readLock(deps.paths);
  if (!lock || lock.jobId !== jobId) throw new Error(`Lock für ${jobId} fehlt`);
  if (!lock.image) throw new Error('Kein Updater-Image für den Job bekannt');
  const { config, docker } = deps;
  const networks: string[] = [];
  for (const net of [config.networks.db, config.networks.updater]) {
    if (await docker.networkExists(net)) networks.push(net);
  }
  const name = jobServiceName(jobId);
  await docker.removeService(name);
  await docker.createJobService({
    name,
    image: lock.image,
    args: ['job-run', jobId],
    env: {
      IPAM_HOME: config.home,
      IPAM_JOB_NETWORKS: networks.join(','),
      IPAM_SELF_IMAGE: lock.image,
      DB_MIGRATE_PASSWORD_FILE: '/run/secrets/db_migrate_password',
    },
    mounts: [
      { source: '/var/run/docker.sock', target: '/var/run/docker.sock' },
      { source: deps.paths.state, target: deps.paths.state },
      { source: deps.paths.backups, target: deps.paths.backups },
      { source: deps.paths.config, target: deps.paths.config, readonly: true },
    ],
    secrets: config.jobSecrets,
    networks,
    labels: { 'ipam.job': jobId, 'ipam.job.kind': lock.kind },
    constraints: ['node.role==manager'],
  });
  await updateLock(deps.paths, jobId, { launches: lock.launches + 1 });
}

/** Schließt einen Job ab, der nicht gestartet werden konnte bzw. aufgegeben wird. */
export async function abandonJob(
  deps: Deps,
  jobId: string,
  kind: JobRequest['kind'],
  request: JobRequest | null,
  error: string,
): Promise<void> {
  const { events } = await readJournalEvents(journalPath(deps.paths, jobId));
  if (!events.some((e) => e.type === 'job.started')) {
    await appendToJournal(deps.paths, jobId, {
      type: 'job.started',
      kind,
      fromVersion: null,
      toVersion: null,
      requestedBy: request?.requestedBy ?? { via: 'cli', userId: null, label: 'ipamctl' },
    });
  }
  const clean = !events.some((e) => e.type === 'step.started' && MUTATING_STEPS.includes(e.step));
  await appendToJournal(deps.paths, jobId, { type: 'job.failed', error, clean });
  await releaseLock(deps.paths, jobId);
}

/** Startet einen vorbereiteten Job; schlägt das fehl, wird der Job sauber abgeschlossen. */
export async function startJob(deps: Deps, request: JobRequest, image: string): Promise<string> {
  const jobId = await prepareJob(deps, request, image);
  try {
    await launchJobService(deps, jobId);
  } catch (error) {
    await abandonJob(
      deps,
      jobId,
      request.kind,
      request,
      `Job konnte nicht gestartet werden: ${errorMessage(error)}`,
    );
  }
  return jobId;
}

export type SuperviseResult = 'terminal' | 'running' | 'relaunched' | 'abandoned' | 'not_locked';

export async function superviseJob(deps: Deps, jobId: string): Promise<SuperviseResult> {
  const { events } = await readJournalEvents(journalPath(deps.paths, jobId));
  if (events.some(isTerminalEvent)) return 'terminal';
  const lock = await readLock(deps.paths).catch(() => null);
  if (!lock || lock.jobId !== jobId) return 'not_locked';

  const name = jobServiceName(jobId);
  const exists = await deps.docker.serviceExists(name);
  const task = exists ? await deps.docker.latestTask(name) : null;
  const finished =
    !exists ||
    (task !== null && task.exitCode !== null) ||
    (task !== null && ['failed', 'rejected', 'orphaned', 'shutdown'].includes(task.state));
  if (!finished) return 'running';

  // Doppelt prüfen: Der Job kann zwischen den Abfragen fertig geworden sein.
  const again = await readJournalEvents(journalPath(deps.paths, jobId));
  if (again.events.some(isTerminalEvent)) return 'terminal';

  if (lock.launches >= MAX_LAUNCHES) {
    await abandonJob(
      deps,
      jobId,
      lock.kind,
      null,
      `Job-Container wurde ${lock.launches}× beendet, ohne den Job abzuschließen (${task?.error ?? task?.state ?? 'Dienst fehlt'})`,
    );
    return 'abandoned';
  }
  try {
    await launchJobService(deps, jobId);
    return 'relaunched';
  } catch (error) {
    await abandonJob(
      deps,
      jobId,
      lock.kind,
      null,
      `Neustart des Jobs fehlgeschlagen: ${errorMessage(error)}`,
    );
    return 'abandoned';
  }
}

/**
 * Verfolgt einen Job bis zum Abschluss: gibt neue Journal-Ereignisse aus und startet den
 * Job-Container bei Übergabe/Absturz neu. Rückgabe: Exit-Code nach `IPAMCTL_EXIT`.
 */
export async function followJob(
  deps: Deps,
  jobId: string,
  options: {
    onEvent?: (event: JournalEvent) => void;
    pollMs?: number;
    superviseEveryMs?: number;
  } = {},
): Promise<number> {
  const pollMs = options.pollMs ?? 1000;
  const superviseEvery = options.superviseEveryMs ?? 5000;
  let seen = 0;
  let lastSupervise = 0;
  for (;;) {
    const { events } = await readJournalEvents(journalPath(deps.paths, jobId));
    for (const e of events) {
      if (e.seq > seen) {
        options.onEvent?.(e);
        seen = e.seq;
      }
    }
    if (events.some(isTerminalEvent)) {
      // Lock spätestens jetzt freigeben (z. B. wenn der Job-Container kurz danach abstürzte).
      await releaseLock(deps.paths, jobId);
      return exitCodeForJournal(events);
    }
    const now = deps.now().getTime();
    if (now - lastSupervise >= superviseEvery) {
      lastSupervise = now;
      const state = await superviseJob(deps, jobId);
      if (state === 'not_locked') {
        const final = await readJournalEvents(journalPath(deps.paths, jobId));
        if (!final.events.some(isTerminalEvent)) return exitCodeForJournal(final.events);
      }
    }
    await deps.sleep(pollMs);
  }
}
