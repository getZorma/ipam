/**
 * Updater-HTTP-API (`ipamctl serve`, docs/contracts/ipamctl.md §6).
 *
 * Reihenfolge je Anfrage:
 * 1. Körper lesen (max. 512 KiB), Pfad/Methode grob prüfen.
 * 2. HMAC (`verifyRequest`, ±60 s) – **vor** jedem Routing: Unsignierte Anfragen erfahren
 *    nicht einmal, welche Pfade existieren.
 * 3. Nonce-Cache: jede Nonce nur einmal innerhalb des Zeitfensters (Replay-Schutz). Erst nach
 *    gültiger Signatur gespeichert, damit Fremde den Cache nicht füllen können.
 * 4. Whitelist: exakt die Routen aus `UPDATER_ROUTES`; Query-Parameter nur bei `events`;
 *    Körper strikt nach Vertrags-Schema (unbekannte Felder ⇒ 400).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  HMAC_MAX_SKEW_SECONDS,
  JOB_ID_PATTERN,
  UPDATER_ERROR_STATUS,
  jobEventsQuerySchema,
  rollbackRequestSchema,
  startBackupRequestSchema,
  startUpdateRequestSchema,
  verifyRequest,
  type UpdaterApi,
  type UpdaterErrorCode,
  type UpdaterRouteName,
} from '@zorma-ipam/updater-contract';
import type { z } from 'zod';
import { UpdaterError, errorMessage } from './errors';
import { redact } from './redact';

export const MAX_BODY_BYTES = 512 * 1024;

/** Nonce-Cache mit Ablauf; bei Überlauf wird abgelehnt statt alte Einträge zu verdrängen. */
export class NonceCache {
  private readonly entries = new Map<string, number>();
  constructor(
    private readonly ttlMs = 2 * HMAC_MAX_SKEW_SECONDS * 1000 + 5000,
    private readonly maxEntries = 10_000,
  ) {}

  /** `true`, wenn die Nonce neu ist (und jetzt gemerkt wird). */
  checkAndRemember(nonce: string, nowMs: number): 'ok' | 'replay' | 'full' {
    if (this.entries.size >= this.maxEntries) this.purge(nowMs);
    const expiry = this.entries.get(nonce);
    if (expiry !== undefined && expiry > nowMs) return 'replay';
    if (this.entries.size >= this.maxEntries) return 'full';
    this.entries.set(nonce, nowMs + this.ttlMs);
    return 'ok';
  }

  purge(nowMs: number): void {
    for (const [nonce, expiry] of this.entries) if (expiry <= nowMs) this.entries.delete(nonce);
  }

  get size(): number {
    return this.entries.size;
  }
}

interface MatchedRoute {
  name: UpdaterRouteName;
  jobId?: string;
}

const JOB_ID_SOURCE = JOB_ID_PATTERN.source.replace(/^\^|\$$/g, '');
const JOB_PATH = new RegExp(`^/v1/jobs/(${JOB_ID_SOURCE})$`);
const JOB_EVENTS_PATH = new RegExp(`^/v1/jobs/(${JOB_ID_SOURCE})/events$`);

/** Feste Whitelist – alles andere ist `not_found`. */
export function matchRoute(method: string, pathname: string): MatchedRoute | null {
  if (method === 'GET') {
    if (pathname === '/v1/status') return { name: 'status' };
    if (pathname === '/v1/jobs') return { name: 'listJobs' };
    if (pathname === '/v1/backups') return { name: 'listBackups' };
    const events = JOB_EVENTS_PATH.exec(pathname);
    if (events) return { name: 'jobEvents', jobId: events[1] };
    const job = JOB_PATH.exec(pathname);
    if (job) return { name: 'getJob', jobId: job[1] };
  }
  if (method === 'POST') {
    if (pathname === '/v1/updates') return { name: 'startUpdate' };
    if (pathname === '/v1/backups') return { name: 'startBackup' };
    if (pathname === '/v1/rollback') return { name: 'rollback' };
  }
  return null;
}

export interface ServerOptions {
  api: UpdaterApi;
  secret: string;
  nonces?: NonceCache;
  now?: () => Date;
  log?: (line: string) => void;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
    'x-content-type-options': 'nosniff',
  });
  res.end(text);
}

function sendError(
  res: ServerResponse,
  code: UpdaterErrorCode,
  message: string,
  jobId?: string,
): void {
  send(res, UPDATER_ERROR_STATUS[code], {
    error: { code, message: redact(message), ...(jobId ? { jobId } : {}) },
  });
}

async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function parseJson<S extends z.ZodType>(body: Buffer, schema: S): z.infer<S> {
  let json: unknown;
  try {
    json = JSON.parse(body.toString('utf8'));
  } catch {
    throw new UpdaterError('invalid_request', 'Körper ist kein gültiges JSON');
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new UpdaterError(
      'invalid_request',
      `Ungültige Anfrage: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
    );
  }
  return parsed.data;
}

export function createRequestHandler(options: ServerOptions) {
  const nonces = options.nonces ?? new NonceCache();
  const now = options.now ?? (() => new Date());
  const log = options.log ?? (() => {});
  if (options.secret.length < 32)
    throw new Error('Updater-Token muss mindestens 32 Zeichen lang sein');

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const rawPath = req.url ?? '/';
    try {
      if (!rawPath.startsWith('/') || rawPath.length > 2048) {
        sendError(res, 'invalid_request', 'Ungültiger Pfad');
        return;
      }
      const body = await readBody(req);
      if (body === null) {
        sendError(res, 'invalid_request', 'Körper zu groß');
        return;
      }

      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v[0] : v;
      const verified = verifyRequest(options.secret, { method, path: rawPath, body }, headers, {
        now: now(),
      });
      if (!verified.ok) {
        const code: UpdaterErrorCode =
          verified.reason === 'timestamp_skew' ? 'timestamp_skew' : 'unauthorized';
        log(`401 ${method} ${rawPath.split('?')[0]} (${verified.reason})`);
        sendError(
          res,
          code,
          verified.reason === 'timestamp_skew'
            ? 'Zeitstempel außerhalb des Fensters'
            : 'Signatur ungültig',
        );
        return;
      }
      if (!/^[A-Za-z0-9_-]{16,128}$/.test(verified.nonce)) {
        sendError(res, 'unauthorized', 'Nonce ungültig');
        return;
      }
      const nonceState = nonces.checkAndRemember(verified.nonce, now().getTime());
      if (nonceState === 'replay') {
        log(`401 ${method} ${rawPath.split('?')[0]} (replay)`);
        sendError(res, 'replay_detected', 'Nonce wurde bereits verwendet');
        return;
      }
      if (nonceState === 'full') {
        sendError(res, 'rate_limited', 'Zu viele Anfragen');
        return;
      }

      const url = new URL(rawPath, 'http://updater.invalid');
      const route = matchRoute(method, url.pathname);
      if (!route) {
        sendError(res, 'not_found', 'Unbekannter Endpunkt');
        return;
      }
      const queryKeys = [...url.searchParams.keys()];
      if (route.name !== 'jobEvents' && queryKeys.length > 0) {
        throw new UpdaterError('invalid_request', 'Query-Parameter sind hier nicht erlaubt');
      }
      if (method === 'GET' && body.length > 0)
        throw new UpdaterError('invalid_request', 'GET ohne Körper');

      log(`${method} ${url.pathname}`);
      switch (route.name) {
        case 'status':
          send(res, 200, await options.api.status());
          return;
        case 'listJobs':
          send(res, 200, await options.api.listJobs());
          return;
        case 'getJob':
          send(res, 200, await options.api.getJob(route.jobId!));
          return;
        case 'jobEvents': {
          if (
            queryKeys.some((k) => k !== 'since' && k !== 'wait') ||
            new Set(queryKeys).size !== queryKeys.length
          ) {
            throw new UpdaterError('invalid_request', 'Nur since und wait sind erlaubt');
          }
          const query = jobEventsQuerySchema.safeParse(Object.fromEntries(url.searchParams));
          if (!query.success) throw new UpdaterError('invalid_request', 'since/wait ungültig');
          send(res, 200, await options.api.jobEvents(route.jobId!, query.data));
          return;
        }
        case 'listBackups':
          send(res, 200, await options.api.listBackups());
          return;
        case 'startUpdate':
          send(res, 202, await options.api.startUpdate(parseJson(body, startUpdateRequestSchema)));
          return;
        case 'startBackup':
          send(res, 202, await options.api.startBackup(parseJson(body, startBackupRequestSchema)));
          return;
        case 'rollback':
          send(res, 202, await options.api.rollback(parseJson(body, rollbackRequestSchema)));
          return;
      }
    } catch (error) {
      if (error instanceof UpdaterError) {
        sendError(res, error.code, error.message, error.jobId);
        return;
      }
      log(`500 ${method} ${rawPath.split('?')[0]}: ${redact(errorMessage(error))}`);
      sendError(res, 'internal', 'Interner Fehler');
    }
  };
}

export function createUpdaterServer(options: ServerOptions): Server {
  const handler = createRequestHandler(options);
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 50;
  return server;
}
