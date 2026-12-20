/**
 * Job-Journal `state/jobs/<jobId>.jsonl` (Schema `journalEventSchema`).
 *
 * - `seq` fortlaufend ab 1; nach einem Absturz liest `Journal.open()` die vorhandenen Zeilen,
 *   verwirft eine unvollständige letzte Zeile und setzt die Zählung fort (Wiederaufnahme).
 * - Jede Zeile wird mit `fsync` geschrieben – nach einem Neustart ist klar, welche Schritte
 *   erledigt sind.
 * - Meldungen laufen durch `redact()` – nie Secrets im Journal.
 */
import { mkdir, open, readFile, readdir, truncate } from 'node:fs/promises';
import path from 'node:path';
import {
  JOB_ID_PATTERN,
  JOB_PLAN,
  isTerminalEvent,
  journalEventSchema,
  type JobDetail,
  type JobKind,
  type JobStep,
  type JobSummary,
  type JournalEvent,
} from '@zorma-ipam/updater-contract';
import { redact } from './redact';
import { journalPath, type Paths } from './state';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type NewJournalEvent = DistributiveOmit<JournalEvent, 'seq' | 'ts' | 'jobId'>;

export type JournalSink = (event: JournalEvent) => void;

function sanitize(event: NewJournalEvent): NewJournalEvent {
  const e = { ...event } as Record<string, unknown>;
  for (const key of ['message', 'error', 'reason'] as const) {
    if (typeof e[key] === 'string') e[key] = redact(e[key]);
  }
  return e as NewJournalEvent;
}

export async function readJournalEvents(
  file: string,
): Promise<{ events: JournalEvent[]; validBytes: number; totalBytes: number }> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { events: [], validBytes: 0, totalBytes: 0 };
    throw error;
  }
  const events: JournalEvent[] = [];
  let validBytes = 0;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    // Die letzte Zeile ohne abschließenden Zeilenumbruch ist unvollständig geschrieben.
    const terminated = i < lines.length - 1;
    if (line.trim()) {
      if (!terminated) break;
      const parsed = (() => {
        try {
          return journalEventSchema.safeParse(JSON.parse(line));
        } catch {
          return null;
        }
      })();
      // Eine kaputte Zeile (Absturz beim Schreiben) beendet das lesbare Journal.
      if (!parsed?.success) break;
      events.push(parsed.data);
    }
    if (terminated) validBytes += Buffer.byteLength(line, 'utf8') + 1;
  }
  return { events, validBytes, totalBytes: Buffer.byteLength(text, 'utf8') };
}

export class Journal {
  readonly jobId: string;
  readonly file: string;
  private readonly list: JournalEvent[];
  private readonly sinks: JournalSink[] = [];
  private readonly now: () => Date;

  private constructor(jobId: string, file: string, events: JournalEvent[], now: () => Date) {
    this.jobId = jobId;
    this.file = file;
    this.list = events;
    this.now = now;
  }

  static async open(
    paths: Paths,
    jobId: string,
    options: { now?: () => Date } = {},
  ): Promise<Journal> {
    const file = journalPath(paths, jobId);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o750 });
    const { events, validBytes, totalBytes } = await readJournalEvents(file);
    if (validBytes < totalBytes) await truncate(file, validBytes);
    return new Journal(jobId, file, events, options.now ?? (() => new Date()));
  }

  onEvent(sink: JournalSink): void {
    this.sinks.push(sink);
  }

  get events(): readonly JournalEvent[] {
    return this.list;
  }

  get lastSeq(): number {
    return this.list.at(-1)?.seq ?? 0;
  }

  get started(): Extract<JournalEvent, { type: 'job.started' }> | undefined {
    return this.list.find(
      (e): e is Extract<JournalEvent, { type: 'job.started' }> => e.type === 'job.started',
    );
  }

  get terminal(): JournalEvent | undefined {
    return this.list.find(isTerminalEvent);
  }

  /** Letztes Ergebnis eines Schritts (`succeeded`/`failed`/`skipped`) oder `undefined`. */
  stepOutcome(step: JobStep): JournalEvent | undefined {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const e = this.list[i]!;
      if (
        (e.type === 'step.succeeded' || e.type === 'step.failed' || e.type === 'step.skipped') &&
        e.step === step
      ) {
        return e;
      }
    }
    return undefined;
  }

  async append(event: NewJournalEvent): Promise<JournalEvent> {
    if (this.terminal) throw new Error(`Journal ${this.jobId} ist bereits abgeschlossen`);
    const full = journalEventSchema.parse({
      ...sanitize(event),
      seq: this.lastSeq + 1,
      ts: this.now().toISOString(),
      jobId: this.jobId,
    });
    const handle = await open(this.file, 'a', 0o640);
    try {
      await handle.appendFile(`${JSON.stringify(full)}\n`, 'utf8');
      await handle.datasync();
    } finally {
      await handle.close();
    }
    this.list.push(full);
    for (const sink of this.sinks) sink(full);
    return full;
  }

  log(
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    step: JobStep | null = null,
  ): Promise<JournalEvent> {
    return this.append({ type: 'log', level, step, message });
  }
}

/** Hängt ein Ereignis ohne offene Journal-Instanz an (z. B. Abschluss durch den Recovery-Lauf). */
export async function appendToJournal(
  paths: Paths,
  jobId: string,
  event: NewJournalEvent,
): Promise<void> {
  const journal = await Journal.open(paths, jobId);
  if (!journal.terminal) await journal.append(event);
}

// --- Zusammenfassungen für API und Status ------------------------------------------------

export function summarizeJob(events: readonly JournalEvent[]): JobDetail | null {
  const started = events.find((e) => e.type === 'job.started');
  if (!started || started.type !== 'job.started') return null;
  const terminal = events.find(isTerminalEvent);
  const kind: JobKind = started.kind;

  const stepState = new Map<JobStep, JobDetail['steps'][number]>();
  const order: JobStep[] = [...JOB_PLAN[kind]];
  for (const step of order)
    stepState.set(step, { step, status: 'pending', startedAt: null, finishedAt: null });
  let currentStep: JobStep | null = null;

  for (const e of events) {
    if (!('step' in e) || e.step === null || e.type === 'log') continue;
    if (!stepState.has(e.step)) {
      order.push(e.step);
      stepState.set(e.step, { step: e.step, status: 'pending', startedAt: null, finishedAt: null });
    }
    const s = stepState.get(e.step)!;
    switch (e.type) {
      case 'step.started':
        s.status = 'running';
        s.startedAt ??= e.ts;
        s.finishedAt = null;
        currentStep = e.step;
        break;
      case 'step.succeeded':
        s.status = 'succeeded';
        s.finishedAt = e.ts;
        break;
      case 'step.failed':
        s.status = 'failed';
        s.finishedAt = e.ts;
        break;
      case 'step.skipped':
        s.status = 'skipped';
        s.finishedAt = e.ts;
        currentStep ??= e.step;
        break;
      default:
        break;
    }
  }

  let status: JobSummary['status'] = 'running';
  let error: string | null = null;
  if (terminal?.type === 'job.succeeded') status = 'succeeded';
  if (terminal?.type === 'job.failed') {
    status = 'failed';
    error = terminal.error;
  }
  if (terminal?.type === 'job.rolled_back') {
    status = 'rolled_back';
    error = terminal.error;
  }

  return {
    id: started.jobId,
    kind,
    status,
    fromVersion: started.fromVersion,
    toVersion: started.toVersion,
    startedAt: started.ts,
    finishedAt: terminal?.ts ?? null,
    requestedBy: started.requestedBy,
    currentStep,
    error,
    steps: order.map((step) => stepState.get(step)!),
    lastSeq: events.at(-1)?.seq ?? 0,
  };
}

export function toSummary(detail: JobDetail): JobSummary {
  const { steps: _steps, lastSeq: _lastSeq, ...summary } = detail;
  return summary;
}

/** Zeitstempel aus der Job-ID (`upd-20261219T101500Z-ab12cd`) für die Sortierung. */
function jobIdTimestamp(id: string): string {
  return id.slice(4, 20);
}

export async function listJobIds(paths: Paths): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(paths.jobs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return entries
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => f.slice(0, -'.jsonl'.length))
    .filter((id) => JOB_ID_PATTERN.test(id))
    .sort((a, b) => jobIdTimestamp(b).localeCompare(jobIdTimestamp(a)) || b.localeCompare(a));
}

export async function loadJobDetail(paths: Paths, jobId: string): Promise<JobDetail | null> {
  const { events } = await readJournalEvents(journalPath(paths, jobId));
  return summarizeJob(events);
}
