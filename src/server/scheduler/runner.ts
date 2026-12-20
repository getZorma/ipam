/**
 * Läufer des In-App-Schedulers (Plan B §3.9) – Besitzer AP-B1.
 *
 * Jeder Job aus `SCHEDULED_JOBS` läuft in seinem Abstand `intervalSeconds`. Vor jedem Lauf
 * nimmt die Instanz den DB-Advisory-Lock `ipam_job_<name>`; ist er belegt, arbeitet gerade ein
 * anderes Replikat und der Lauf entfällt. Jobs sind idempotent – läuft ein Job bei mehreren
 * Replikaten nacheinander mehrfach, schadet das nicht. Fehler werden geloggt und beenden den
 * Scheduler nicht.
 *
 * Start: `src/instrumentation.ts` (einmal je Server-Instanz). Nicht im Build, nicht in Tests.
 */
import 'server-only';
import { logger } from '../log';
import { withAdvisoryLock } from '../repo/scheduler-repo';
import { SCHEDULED_JOBS, type ScheduledJob } from './index';

export type JobOutcome = 'ran' | 'skipped' | 'failed';

export const jobLockName = (job: Pick<ScheduledJob, 'name'>): string =>
  `ipam_job_${job.name.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}`;

/** Ein Lauf eines Jobs unter Advisory-Lock. Wirft nie. */
export async function runJobOnce(job: ScheduledJob): Promise<JobOutcome> {
  const started = Date.now();
  try {
    const ran = await withAdvisoryLock(jobLockName(job), () => job.run());
    if (!ran) {
      logger.debug({ job: job.name }, 'Job übersprungen – läuft auf einer anderen Instanz');
      return 'skipped';
    }
    logger.debug({ job: job.name, ms: Date.now() - started }, 'Job gelaufen');
    return 'ran';
  } catch (error) {
    logger.error({ err: error, job: job.name, owner: job.owner }, 'Job fehlgeschlagen');
    return 'failed';
  }
}

interface RunnerState {
  timers: Set<ReturnType<typeof setTimeout>>;
  stopped: boolean;
}

// Über HMR-Neuladungen hinweg höchstens ein Läufer je Prozess.
const globalState = globalThis as typeof globalThis & { __ipamScheduler?: RunnerState };

export interface SchedulerOptions {
  jobs?: readonly ScheduledJob[];
  /** Verzögerung des ersten Laufs je Job (Standard: zufällig 5–30 s nach dem Start). */
  initialDelayMs?: (job: ScheduledJob) => number;
}

const defaultInitialDelay = (): number => 5_000 + Math.floor(Math.random() * 25_000);

/**
 * Startet den Scheduler. Mehrfacher Aufruf ist wirkungslos.
 *
 * @returns Funktion zum Anhalten (Tests, sauberes Beenden).
 */
export function startScheduler(options: SchedulerOptions = {}): () => void {
  if (globalState.__ipamScheduler && !globalState.__ipamScheduler.stopped) {
    return stopScheduler;
  }
  const state: RunnerState = { timers: new Set(), stopped: false };
  globalState.__ipamScheduler = state;
  const jobs = options.jobs ?? SCHEDULED_JOBS;

  const schedule = (job: ScheduledJob, delayMs: number) => {
    if (state.stopped) return;
    const timer = setTimeout(() => {
      state.timers.delete(timer);
      void runJobOnce(job).finally(() => schedule(job, Math.max(1, job.intervalSeconds) * 1000));
    }, delayMs);
    // Der Timer hält den Prozess nicht am Leben.
    timer.unref?.();
    state.timers.add(timer);
  };

  for (const job of jobs) schedule(job, (options.initialDelayMs ?? defaultInitialDelay)(job));
  logger.info({ jobs: jobs.map((job) => job.name) }, 'Scheduler gestartet');
  return stopScheduler;
}

export function stopScheduler(): void {
  const state = globalState.__ipamScheduler;
  if (!state) return;
  state.stopped = true;
  for (const timer of state.timers) clearTimeout(timer);
  state.timers.clear();
}
