/**
 * Schritt-Engine eines Jobs mit Wiederaufnahme über das Journal.
 *
 * `ctx.step(name, fn)`:
 * - Schritt im Journal bereits erfolgreich ⇒ wird nicht erneut ausgeführt, gespeicherte Daten
 *   (`step.succeeded.data`) werden zurückgegeben.
 * - Schritt bereits fehlgeschlagen ⇒ derselbe Fehler wird erneut geworfen, ohne den Schritt zu
 *   wiederholen. Damit nimmt ein neu gestarteter Job exakt denselben Fehlerpfad (z. B. Restore
 *   nach fehlgeschlagener Migration – nie ein zweiter Migrationsversuch).
 * - Schritt begonnen, aber nicht beendet (Absturz) ⇒ wird erneut ausgeführt; alle Schritte sind
 *   idempotent.
 */
import {
  IPAMCTL_EXIT,
  type IpamctlExitCode,
  type JobKind,
  type JobStep,
  type JournalEvent,
} from '@zorma-ipam/updater-contract';
import { errorMessage, isManifestCode } from '../errors';
import type { Journal } from '../journal';
import type { Deps } from '../deps';

/** Fehler eines Schritts; `code` (z. B. `manifest_signature_invalid`) steht als Präfix im Journal. */
export class StepFailure extends Error {
  readonly step: JobStep;
  readonly code: string | null;
  constructor(step: JobStep, message: string, code: string | null = null) {
    super(message);
    this.name = 'StepFailure';
    this.step = step;
    this.code = code;
  }
}

/** Der Job wird von einem neu gestarteten Swarm-Job (mit Netzanbindung) fortgesetzt. */
export class Handoff extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Handoff';
  }
}

/** Ein Fehler mit Code, den ein Schritt werfen kann (z. B. Manifest abgelehnt). */
export class CodedError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const CODE_PREFIX = /^([a-z_]+): /;

export function formatStepError(code: string | null, message: string): string {
  return code ? `${code}: ${message}` : message;
}

export function parseStepError(error: string): { code: string | null; message: string } {
  const m = CODE_PREFIX.exec(error);
  return m ? { code: m[1]!, message: error.slice(m[0].length) } : { code: null, message: error };
}

export type StepData = Record<string, unknown>;

export class JobContext {
  readonly journal: Journal;
  readonly deps: Deps;
  readonly kind: JobKind;
  private resumed = false;

  constructor(journal: Journal, deps: Deps, kind: JobKind) {
    this.journal = journal;
    this.deps = deps;
    this.kind = kind;
  }

  get jobId(): string {
    return this.journal.jobId;
  }

  log(
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    step: JobStep | null = null,
  ): Promise<JournalEvent> {
    return this.journal.log(level, message, step);
  }

  async step<T extends StepData | void>(step: JobStep, fn: () => Promise<T>): Promise<T> {
    const outcome = this.journal.stepOutcome(step);
    if (outcome?.type === 'step.succeeded') {
      if (!this.resumed) {
        this.resumed = true;
        await this.log(
          'info',
          'Job wird fortgesetzt – bereits erledigte Schritte werden übersprungen',
        );
      }
      return (outcome.data ?? undefined) as T;
    }
    if (outcome?.type === 'step.failed') {
      const parsed = parseStepError(outcome.error);
      throw new StepFailure(step, parsed.message, parsed.code);
    }
    if (outcome?.type === 'step.skipped') return undefined as T;

    await this.journal.append({ type: 'step.started', step });
    try {
      const data = await fn();
      await this.journal.append(
        data && Object.keys(data).length > 0
          ? { type: 'step.succeeded', step, data: data as StepData }
          : { type: 'step.succeeded', step },
      );
      return data;
    } catch (error) {
      if (error instanceof Handoff) throw error;
      const code = error instanceof CodedError ? error.code : null;
      const message = errorMessage(error);
      await this.journal.append({
        type: 'step.failed',
        step,
        error: formatStepError(code, message),
      });
      throw new StepFailure(step, message, code);
    }
  }

  async skip(step: JobStep, reason: string): Promise<void> {
    if (this.journal.stepOutcome(step)) return;
    await this.journal.append({ type: 'step.skipped', step, reason });
  }

  /** Läuft der Job im angegebenen Netz? Sonst Übergabe an einen neuen Job-Container. */
  async requireNetwork(network: string, reason: string): Promise<void> {
    if (this.deps.attachedNetworks.includes(network)) return;
    await this.log('info', `Fortsetzung in neuem Job-Container mit Netz ${network} (${reason})`);
    throw new Handoff(`Netz ${network} fehlt`);
  }

  async succeed(): Promise<void> {
    await this.journal.append({ type: 'job.succeeded' });
  }

  async fail(error: string, clean: boolean): Promise<void> {
    await this.journal.append({ type: 'job.failed', error, clean });
  }

  async rolledBack(method: 'images' | 'restore', error: string): Promise<void> {
    await this.journal.append({ type: 'job.rolled_back', method, error });
  }
}

/** Exit-Code (`IPAMCTL_EXIT`) aus dem abgeschlossenen Journal. */
export function exitCodeForJournal(events: readonly JournalEvent[]): IpamctlExitCode {
  const terminal = events.find(
    (e) => e.type === 'job.succeeded' || e.type === 'job.failed' || e.type === 'job.rolled_back',
  );
  if (!terminal) return IPAMCTL_EXIT.ERROR;
  if (terminal.type === 'job.succeeded') return IPAMCTL_EXIT.OK;
  if (terminal.type === 'job.rolled_back') return IPAMCTL_EXIT.FAILED_ROLLED_BACK;
  if (terminal.type !== 'job.failed') return IPAMCTL_EXIT.ERROR;

  const started = events.find((e) => e.type === 'job.started');
  const kind = started?.type === 'job.started' ? started.kind : null;
  const failed = [...events].reverse().find((e) => e.type === 'step.failed');
  const { code } = parseStepError(failed?.type === 'step.failed' ? failed.error : terminal.error);

  if (code && isManifestCode(code)) return IPAMCTL_EXIT.MANIFEST_REJECTED;
  if (code === 'busy') return IPAMCTL_EXIT.BUSY;
  if (code === 'usage' || code === 'rollback_unavailable') return IPAMCTL_EXIT.USAGE;
  if (code === 'noop') return IPAMCTL_EXIT.NOOP;
  if (!terminal.clean) return IPAMCTL_EXIT.FAILED_UNRECOVERED;
  if (failed?.type === 'step.failed' && failed.step === 'preflight')
    return IPAMCTL_EXIT.PREFLIGHT_FAILED;
  // Sauber abgebrochen nach dem Preflight: die bisherige Version läuft unverändert weiter.
  if (kind === 'update' || kind === 'rollback') return IPAMCTL_EXIT.FAILED_ROLLED_BACK;
  return IPAMCTL_EXIT.ERROR;
}
