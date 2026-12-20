/**
 * HTTP-API des Updater-Service (Plan B §3.7) – nur im internen Netz `updater_net`, nur für die
 * App erreichbar, jede Anfrage HMAC-signiert (hmac.ts).
 *
 * Whitelist: Es gibt ausschließlich die Aktionen unten. Keine freien Parameter für Images,
 * Befehle, Mounts oder Service-Namen. Restore, Konfigurations- und Kanaländerungen gibt es
 * nur über `setup.sh`. Ein Job zur Zeit.
 */
import { z } from 'zod';
import {
  JOB_KINDS,
  JOB_STATUSES,
  jobIdSchema,
  jobStepSchema,
  journalEventSchema,
  requestedBySchema,
} from './journal';
import { backupMetaSchema } from './state';
import { channelSchema, versionSchema } from './version';

export const UPDATER_DEFAULT_PORT = 9000;
export const UPDATER_API_PREFIX = '/v1';

export const UPDATER_ROUTES = {
  status: { method: 'GET', path: '/v1/status' },
  startUpdate: { method: 'POST', path: '/v1/updates' },
  listJobs: { method: 'GET', path: '/v1/jobs' },
  getJob: { method: 'GET', path: '/v1/jobs/:id' },
  jobEvents: { method: 'GET', path: '/v1/jobs/:id/events' },
  listBackups: { method: 'GET', path: '/v1/backups' },
  startBackup: { method: 'POST', path: '/v1/backups' },
  rollback: { method: 'POST', path: '/v1/rollback' },
} as const;
export type UpdaterRouteName = keyof typeof UPDATER_ROUTES;

// --- Gemeinsame Typen -------------------------------------------------------------------

export const jobSummarySchema = z.object({
  id: jobIdSchema,
  kind: z.enum(JOB_KINDS),
  status: z.enum(JOB_STATUSES),
  fromVersion: versionSchema.nullable(),
  toVersion: versionSchema.nullable(),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  requestedBy: requestedBySchema,
  /** Laufender bzw. zuletzt begonnener Schritt. */
  currentStep: jobStepSchema.nullable(),
  error: z.string().nullable(),
});
export type JobSummary = z.infer<typeof jobSummarySchema>;

export const jobDetailSchema = jobSummarySchema.extend({
  steps: z.array(
    z.object({
      step: jobStepSchema,
      status: z.enum(['pending', 'running', 'succeeded', 'failed', 'skipped']),
      startedAt: z.iso.datetime().nullable(),
      finishedAt: z.iso.datetime().nullable(),
    }),
  ),
  /** Höchste vergebene `seq` im Journal. */
  lastSeq: z.number().int().nonnegative(),
});
export type JobDetail = z.infer<typeof jobDetailSchema>;

// --- GET /v1/status ---------------------------------------------------------------------

export const statusResponseSchema = z.object({
  /** Installierte Version (`state/current.json`); `null` vor der Erstinstallation. */
  version: versionSchema.nullable(),
  channel: channelSchema,
  /** Version des Updater-Images, das diese API bedient. */
  updaterVersion: versionSchema,
  state: z.enum(['idle', 'busy']),
  currentJob: jobSummarySchema.nullable(),
  lastJob: jobSummarySchema.nullable(),
  /** Vorversion (`state/previous.json`) und ob ein Rollback zulässig ist. */
  previousVersion: versionSchema.nullable(),
  rollback: z.object({
    available: z.boolean(),
    /** `images` (reversibel) oder `restore` (Contract-Release: Restore des Pre-Update-Backups). */
    method: z.enum(['images', 'restore']).nullable(),
  }),
  lastBackupAt: z.iso.datetime().nullable(),
});
export type StatusResponse = z.infer<typeof statusResponseSchema>;

// --- POST /v1/updates -------------------------------------------------------------------

export const startUpdateRequestSchema = z.strictObject({
  /** Unveränderter Text von `release.json` – exakt die signierten Bytes (UTF-8). */
  manifest: z.string().min(2).max(200_000),
  /** Inhalt von `release.json.sig`: Ed25519-Signatur, Base64. */
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
  requestedBy: requestedBySchema,
});
export type StartUpdateRequest = z.infer<typeof startUpdateRequestSchema>;

/** 202 Accepted. */
export const jobAcceptedResponseSchema = z.object({ jobId: jobIdSchema });
export type JobAcceptedResponse = z.infer<typeof jobAcceptedResponseSchema>;

// --- GET /v1/jobs, /v1/jobs/:id, /v1/jobs/:id/events ------------------------------------

export const listJobsResponseSchema = z.object({
  /** Neueste zuerst, höchstens 50. */
  jobs: z.array(jobSummarySchema),
});
export type ListJobsResponse = z.infer<typeof listJobsResponseSchema>;

export const jobEventsQuerySchema = z.object({
  /** Nur Ereignisse mit `seq > since`. */
  since: z.coerce.number().int().nonnegative().default(0),
  /** Long-Polling: bis zu so viele Sekunden auf neue Ereignisse warten (0 = sofort antworten). */
  wait: z.coerce.number().int().min(0).max(25).default(0),
});
export type JobEventsQuery = z.infer<typeof jobEventsQuerySchema>;

export const jobEventsResponseSchema = z.object({
  events: z.array(journalEventSchema),
  /** Wert für das nächste `since`. */
  lastSeq: z.number().int().nonnegative(),
  /** Job ist beendet – es kommen keine weiteren Ereignisse. */
  done: z.boolean(),
});
export type JobEventsResponse = z.infer<typeof jobEventsResponseSchema>;

// --- Backups ----------------------------------------------------------------------------

export const startBackupRequestSchema = z.strictObject({ requestedBy: requestedBySchema });
export type StartBackupRequest = z.infer<typeof startBackupRequestSchema>;

export const listBackupsResponseSchema = z.object({
  /** Nur Metadaten – Dumps verlassen den Host nie über diese API. */
  backups: z.array(backupMetaSchema),
});
export type ListBackupsResponse = z.infer<typeof listBackupsResponseSchema>;

// --- POST /v1/rollback ------------------------------------------------------------------

export const rollbackRequestSchema = z.strictObject({
  requestedBy: requestedBySchema,
  /** Muss der Version aus `status.previousVersion` entsprechen (Schutz vor veralteter Ansicht). */
  expectedPreviousVersion: versionSchema,
});
export type RollbackRequest = z.infer<typeof rollbackRequestSchema>;

// --- Fehler -----------------------------------------------------------------------------

export const UPDATER_ERROR_CODES = [
  // 401 – HMAC
  'unauthorized',
  'timestamp_skew',
  'replay_detected',
  // 400
  'invalid_request',
  'invalid_manifest',
  // 403 – Manifest abgelehnt
  'manifest_signature_invalid',
  'registry_not_allowed',
  'channel_mismatch',
  'version_not_newer',
  'upgrade_path_violation',
  'docker_version_too_old',
  // 404 / 409 / 429
  'not_found',
  'busy',
  'rollback_unavailable',
  'rate_limited',
  // 500
  'internal',
] as const;
export type UpdaterErrorCode = (typeof UPDATER_ERROR_CODES)[number];

export const updaterErrorResponseSchema = z.object({
  error: z.object({
    code: z.enum(UPDATER_ERROR_CODES),
    message: z.string(),
    /** Bei `busy`: der laufende Job. */
    jobId: jobIdSchema.optional(),
  }),
});
export type UpdaterErrorResponse = z.infer<typeof updaterErrorResponseSchema>;

export const UPDATER_ERROR_STATUS: Readonly<Record<UpdaterErrorCode, number>> = {
  unauthorized: 401,
  timestamp_skew: 401,
  replay_detected: 401,
  invalid_request: 400,
  invalid_manifest: 400,
  manifest_signature_invalid: 403,
  registry_not_allowed: 403,
  channel_mismatch: 403,
  version_not_newer: 403,
  upgrade_path_violation: 403,
  docker_version_too_old: 403,
  not_found: 404,
  busy: 409,
  rollback_unavailable: 409,
  rate_limited: 429,
  internal: 500,
};

/**
 * Client-Sicht der API – implementiert von `src/server/updater-client` (B8) und in Tests
 * durch eine Attrappe ersetzbar.
 */
export interface UpdaterApi {
  status(): Promise<StatusResponse>;
  startUpdate(request: StartUpdateRequest): Promise<JobAcceptedResponse>;
  listJobs(): Promise<ListJobsResponse>;
  getJob(jobId: string): Promise<JobDetail>;
  jobEvents(jobId: string, query?: Partial<JobEventsQuery>): Promise<JobEventsResponse>;
  listBackups(): Promise<ListBackupsResponse>;
  startBackup(request: StartBackupRequest): Promise<JobAcceptedResponse>;
  rollback(request: RollbackRequest): Promise<JobAcceptedResponse>;
}
