/**
 * Job-Journal (Plan B §3.4): jeder Schritt eines `ipamctl`-Jobs wird als eine JSON-Zeile nach
 * `<IPAM_HOME>/state/jobs/<jobId>.jsonl` geschrieben. Dasselbe Format liefert die Updater-API
 * (`GET /v1/jobs/:id/events`), der SSE-Stream der Web-App und die Terminalausgabe von `setup.sh`.
 */
import { z } from 'zod';
import { versionSchema } from './version';

export const JOB_KINDS = ['install', 'update', 'backup', 'rollback', 'restore'] as const;
export type JobKind = (typeof JOB_KINDS)[number];

/** `upd-20261219T101500Z-ab12cd` – auch Name des Swarm-Jobs (`ipam-job-<id>`). */
export const JOB_ID_PATTERN = /^[a-z]{3}-\d{8}T\d{6}Z-[a-z0-9]{6}$/;
export const jobIdSchema = z.string().regex(JOB_ID_PATTERN);

export const JOB_STEPS = [
  // Update (B §3.4, Schritte 0–7)
  'preflight',
  'pull_images',
  'maintenance_on',
  'backup',
  'migrate',
  'deploy',
  'verify',
  'finalize',
  // Fehlerpfad / Rollback / Restore
  'restore_db',
  'redeploy_previous',
  'maintenance_off',
  // Installation / Restore
  'start_db',
  'scale_down',
  'safety_backup',
] as const;
export type JobStep = (typeof JOB_STEPS)[number];
export const jobStepSchema = z.enum(JOB_STEPS);

/** Reihenfolge der Schritte je Job-Art (für Fortschrittsanzeigen). */
export const JOB_PLAN: Readonly<Record<JobKind, readonly JobStep[]>> = {
  install: ['preflight', 'pull_images', 'start_db', 'migrate', 'deploy', 'verify', 'finalize'],
  update: [
    'preflight',
    'pull_images',
    'maintenance_on',
    'backup',
    'migrate',
    'deploy',
    'verify',
    'finalize',
  ],
  backup: ['preflight', 'backup', 'finalize'],
  rollback: ['preflight', 'maintenance_on', 'redeploy_previous', 'verify', 'finalize'],
  restore: [
    'preflight',
    'scale_down',
    'safety_backup',
    'restore_db',
    'deploy',
    'verify',
    'finalize',
  ],
};

export const JOB_STATUSES = ['running', 'succeeded', 'failed', 'rolled_back'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const requestedBySchema = z.strictObject({
  /** `web` = Web-Updater, `cli` = setup.sh/ipamctl, `scheduler` = geplantes Backup. */
  via: z.enum(['web', 'cli', 'scheduler']),
  /** Benutzer-ID der Web-App (nur `via = 'web'`). */
  userId: z.number().int().positive().nullable(),
  /** Anzeigename bzw. Shell-Benutzer. */
  label: z.string().max(255),
});
export type RequestedBy = z.infer<typeof requestedBySchema>;

const base = {
  /** Fortlaufend ab 1 je Job – Grundlage von `?since=` und SSE-`Last-Event-ID`. */
  seq: z.number().int().positive(),
  ts: z.iso.datetime(),
  jobId: jobIdSchema,
};

export const journalEventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...base,
    type: z.literal('job.started'),
    kind: z.enum(JOB_KINDS),
    fromVersion: versionSchema.nullable(),
    toVersion: versionSchema.nullable(),
    requestedBy: requestedBySchema,
  }),
  z.strictObject({ ...base, type: z.literal('step.started'), step: jobStepSchema }),
  z.strictObject({
    ...base,
    type: z.literal('step.succeeded'),
    step: jobStepSchema,
    /** z. B. `{ backupFile, schemaVersion }`. */
    data: z.record(z.string(), z.unknown()).optional(),
  }),
  z.strictObject({
    ...base,
    type: z.literal('step.skipped'),
    step: jobStepSchema,
    reason: z.string(),
  }),
  z.strictObject({
    ...base,
    type: z.literal('step.failed'),
    step: jobStepSchema,
    error: z.string(),
  }),
  z.strictObject({
    ...base,
    type: z.literal('log'),
    level: z.enum(['debug', 'info', 'warn', 'error']),
    step: jobStepSchema.nullable(),
    /** Niemals Secrets, Tokens oder Passwörter. */
    message: z.string(),
  }),
  z.strictObject({ ...base, type: z.literal('job.succeeded') }),
  z.strictObject({
    ...base,
    type: z.literal('job.failed'),
    error: z.string(),
    /** `true`: Zustand unverändert bzw. vollständig zurückgerollt. */
    clean: z.boolean(),
  }),
  z.strictObject({
    ...base,
    type: z.literal('job.rolled_back'),
    /** `images`: nur Images zurück (reversibel); `restore`: Restore des Pre-Update-Backups. */
    method: z.enum(['images', 'restore']),
    error: z.string(),
  }),
]);
export type JournalEvent = z.infer<typeof journalEventSchema>;

export const TERMINAL_EVENT_TYPES = ['job.succeeded', 'job.failed', 'job.rolled_back'] as const;

export function isTerminalEvent(event: JournalEvent): boolean {
  return (TERMINAL_EVENT_TYPES as readonly string[]).includes(event.type);
}

/** Eine JSONL-Zeile lesen; wirft bei ungültigem Format. */
export function parseJournalLine(line: string): JournalEvent {
  return journalEventSchema.parse(JSON.parse(line));
}

export function serializeJournalEvent(event: JournalEvent): string {
  return JSON.stringify(journalEventSchema.parse(event));
}
