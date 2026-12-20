/**
 * Client der Updater-HTTP-API (Plan B §3.7, `docs/contracts/ipamctl.md` §6).
 *
 * Jede Anfrage trägt die HMAC-Header aus `signRequest()` (Secret `UPDATER_TOKEN`, Docker-Secret
 * `ipam_updater_token`). Die Web-App hat keinen Docker-Socket; sie spricht nur diese kleine,
 * whitelist-basierte API im internen Netz `updater_net` an. Antworten werden gegen die
 * Zod-Schemata des Vertragspakets geprüft.
 */
import 'server-only';
import {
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
  UPDATER_ROUTES,
  type UpdaterApi,
  type UpdaterErrorCode,
  jobAcceptedResponseSchema,
  jobDetailSchema,
  jobEventsResponseSchema,
  jobIdSchema,
  listBackupsResponseSchema,
  listJobsResponseSchema,
  signRequest,
  statusResponseSchema,
  updaterErrorResponseSchema,
} from '@zorma-ipam/updater-contract';
import type { z } from 'zod';
import { getEnv } from '../config/env';
import { UpstreamUnavailableError, ValidationError } from '../errors';

/** Fehlerantwort des Updaters (`error.code` aus `UPDATER_ERROR_CODES`). */
export class UpdaterError extends Error {
  readonly code: UpdaterErrorCode;
  readonly status: number;
  readonly jobId?: string;

  constructor(code: UpdaterErrorCode, status: number, message: string, jobId?: string) {
    super(message);
    this.name = 'UpdaterError';
    this.code = code;
    this.status = status;
    this.jobId = jobId;
  }
}

export interface UpdaterClientOptions {
  baseUrl: string;
  /** HMAC-Secret; ohne Secret ist der Updater nicht erreichbar. */
  token: string | undefined;
  /** Standard 10 s; Long-Polling verlängert um die Wartezeit. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** Pfadsegment einer Job-ID – verhindert Pfad-Einschleusung (`../`). */
export function assertJobId(jobId: string): string {
  if (!jobIdSchema.safeParse(jobId).success) {
    throw new ValidationError([
      { path: 'jobId', code: 'invalid_job_id', message: 'Ungültige Job-ID' },
    ]);
  }
  return jobId;
}

export function createUpdaterClient(options: UpdaterClientOptions): UpdaterApi {
  const doFetch = options.fetch ?? fetch;

  async function request<S extends z.ZodType>(
    method: 'GET' | 'POST',
    path: string,
    schema: S,
    body?: unknown,
    waitSeconds = 0,
  ): Promise<z.infer<S>> {
    if (!options.token) {
      throw new UpstreamUnavailableError({ detail: 'UPDATER_TOKEN ist nicht konfiguriert' });
    }
    const rawBody = body === undefined ? '' : JSON.stringify(body);
    const headers: Record<string, string> = {
      ...signRequest(options.token, { method, path, body: rawBody }),
      accept: 'application/json',
    };
    if (rawBody) headers['content-type'] = 'application/json';

    let response: Response;
    try {
      response = await doFetch(new URL(path, options.baseUrl), {
        method,
        headers,
        body: rawBody || undefined,
        redirect: 'error',
        signal: AbortSignal.timeout((options.timeoutMs ?? 10_000) + waitSeconds * 1000),
      });
    } catch (cause) {
      throw new UpstreamUnavailableError({ detail: 'Updater nicht erreichbar', cause });
    }

    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      throw new UpstreamUnavailableError({ detail: 'Updater lieferte keine gültige Antwort' });
    }
    if (!response.ok) {
      const parsed = updaterErrorResponseSchema.safeParse(json);
      if (!parsed.success) {
        throw new UpstreamUnavailableError({ detail: `Updater antwortete mit ${response.status}` });
      }
      const { code, message, jobId } = parsed.data.error;
      throw new UpdaterError(code, response.status, message, jobId);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new UpstreamUnavailableError({
        detail: 'Updater-Antwort entspricht nicht dem Vertrag',
      });
    }
    return parsed.data;
  }

  return {
    status: (): Promise<StatusResponse> =>
      request('GET', UPDATER_ROUTES.status.path, statusResponseSchema),
    startUpdate: (req: StartUpdateRequest): Promise<JobAcceptedResponse> =>
      request('POST', UPDATER_ROUTES.startUpdate.path, jobAcceptedResponseSchema, req),
    listJobs: (): Promise<ListJobsResponse> =>
      request('GET', UPDATER_ROUTES.listJobs.path, listJobsResponseSchema),
    getJob: async (jobId: string): Promise<JobDetail> =>
      request('GET', `/v1/jobs/${assertJobId(jobId)}`, jobDetailSchema),
    jobEvents: async (
      jobId: string,
      query: Partial<JobEventsQuery> = {},
    ): Promise<JobEventsResponse> => {
      const search = new URLSearchParams();
      if (query.since !== undefined) search.set('since', String(query.since));
      if (query.wait) search.set('wait', String(query.wait));
      const suffix = search.size ? `?${search}` : '';
      return request(
        'GET',
        `/v1/jobs/${assertJobId(jobId)}/events${suffix}`,
        jobEventsResponseSchema,
        undefined,
        query.wait ?? 0,
      );
    },
    listBackups: (): Promise<ListBackupsResponse> =>
      request('GET', UPDATER_ROUTES.listBackups.path, listBackupsResponseSchema),
    startBackup: (req: StartBackupRequest): Promise<JobAcceptedResponse> =>
      request('POST', UPDATER_ROUTES.startBackup.path, jobAcceptedResponseSchema, req),
    rollback: (req: RollbackRequest): Promise<JobAcceptedResponse> =>
      request('POST', UPDATER_ROUTES.rollback.path, jobAcceptedResponseSchema, req),
  };
}

/** Client mit Konfiguration aus der Umgebung (`UPDATER_URL`, `UPDATER_TOKEN[_FILE]`). */
function fromEnv(): UpdaterApi {
  const env = getEnv();
  return createUpdaterClient({ baseUrl: env.UPDATER_URL, token: env.UPDATER_TOKEN });
}

/** Die Konfiguration wird je Aufruf gelesen, damit Tests und Secret-Rotation greifen. */
export const updaterClient: UpdaterApi = {
  status: () => fromEnv().status(),
  startUpdate: (req) => fromEnv().startUpdate(req),
  listJobs: () => fromEnv().listJobs(),
  getJob: (jobId) => fromEnv().getJob(jobId),
  jobEvents: (jobId, query) => fromEnv().jobEvents(jobId, query),
  listBackups: () => fromEnv().listBackups(),
  startBackup: (req) => fromEnv().startBackup(req),
  rollback: (req) => fromEnv().rollback(req),
};
