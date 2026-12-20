/**
 * Updater-Attrappe als lokaler HTTP-Server (implementiert `UpdaterApi` über HTTP inkl. HMAC-
 * Prüfung) und Release-Feed (Kanal-Index + Manifest + Signatur).
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  type BackupMeta,
  type JobDetail,
  type JournalEvent,
  type StatusResponse,
  verifyRequest,
} from '@zorma-ipam/updater-contract';

export const TOKEN = 'test-updater-token';
export const JOB_ID = 'upd-20261219T101500Z-ab12cd';
const DIGEST = `sha256:${'a'.repeat(64)}`;
const SIGNATURE = `${'A'.repeat(86)}==`;

export interface MockUpdater {
  url: string;
  /** Alle eingegangenen Anfragen (Methode, Pfad, Body, HMAC-Ergebnis). */
  requests: { method: string; path: string; body: string; hmacOk: boolean }[];
  status: StatusResponse;
  backups: BackupMeta[];
  events: JournalEvent[];
  /** Fehlerantwort für `POST /v1/updates` erzwingen. */
  failUpdate: { status: number; code: string } | null;
  close(): Promise<void>;
}

export function baseStatus(overrides: Partial<StatusResponse> = {}): StatusResponse {
  return {
    version: '1.2.0',
    channel: 'stable',
    updaterVersion: '1.2.0',
    state: 'idle',
    currentJob: null,
    lastJob: null,
    previousVersion: null,
    rollback: { available: false, method: null },
    lastBackupAt: null,
    ...overrides,
  };
}

export async function startMockUpdater(): Promise<MockUpdater> {
  const seenNonces = new Set<string>();
  const mock: MockUpdater = {
    url: '',
    requests: [],
    status: baseStatus(),
    backups: [],
    events: [],
    failUpdate: null,
    close: async () => {},
  };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const path = request.url ?? '';
      const method = request.method ?? 'GET';
      const verified = verifyRequest(TOKEN, { method, path, body }, request.headers as never);
      const replay = verified.ok && seenNonces.has(verified.nonce);
      if (verified.ok) seenNonces.add(verified.nonce);
      const hmacOk = verified.ok && !replay;
      mock.requests.push({ method, path, body, hmacOk });
      const send = (status: number, json: unknown) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(json));
      };
      if (!hmacOk) {
        return send(401, { error: { code: 'unauthorized', message: 'HMAC ungültig' } });
      }
      const route = `${method} ${path.split('?')[0]}`;
      if (route === 'GET /v1/status') return send(200, mock.status);
      if (route === 'POST /v1/updates') {
        if (mock.failUpdate) {
          return send(mock.failUpdate.status, {
            error: { code: mock.failUpdate.code, message: 'abgelehnt' },
          });
        }
        return send(202, { jobId: JOB_ID });
      }
      if (route === 'POST /v1/backups' || route === 'POST /v1/rollback') {
        return send(202, { jobId: JOB_ID });
      }
      if (route === 'GET /v1/jobs') return send(200, { jobs: [] });
      if (route === 'GET /v1/backups') return send(200, { backups: mock.backups });
      if (route.startsWith('GET /v1/jobs/') && route.endsWith('/events')) {
        const since = Number(new URL(path, 'http://x').searchParams.get('since') ?? 0);
        const events = mock.events.filter((e) => e.seq > since);
        return send(200, { events, lastSeq: mock.events.at(-1)?.seq ?? 0, done: true });
      }
      if (route.startsWith('GET /v1/jobs/')) {
        const detail: JobDetail = {
          id: JOB_ID,
          kind: 'update',
          status: 'running',
          fromVersion: '1.2.0',
          toVersion: '1.3.0',
          startedAt: '2026-12-19T10:15:00.000Z',
          finishedAt: null,
          requestedBy: { via: 'web', userId: 1, label: 'Admin' },
          currentStep: 'preflight',
          error: null,
          steps: [],
          lastSeq: mock.events.at(-1)?.seq ?? 0,
        };
        return send(200, detail);
      }
      return send(404, { error: { code: 'not_found', message: 'unbekannt' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  mock.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mock.close = () => new Promise((resolve) => server.close(() => resolve()));
  return mock;
}

export interface FeedRelease {
  version: string;
  minUpgradeFrom?: string;
  securityFix?: boolean;
  contract?: boolean;
  changelog?: string;
}

export interface MockFeed {
  url: string;
  hits: string[];
  close(): Promise<void>;
}

/** Release-Feed: `/download/channels/stable.json`, `/assets/<version>/release.json[.sig]`. */
export async function startMockFeed(releases: FeedRelease[]): Promise<MockFeed> {
  const feed: MockFeed = { url: '', hits: [], close: async () => {} };
  const manifestFor = (r: FeedRelease) => ({
    schema: 1,
    version: r.version,
    channel: 'stable',
    publishedAt: '2026-12-01T00:00:00.000Z',
    images: {
      app: `ghcr.io/getzorma/ipam-app@${DIGEST}`,
      updater: `ghcr.io/getzorma/ipam-updater@${DIGEST}`,
      proxy: `docker.io/library/caddy@${DIGEST}`,
      mariadb: `docker.io/library/mariadb@${DIGEST}`,
    },
    minUpgradeFrom: r.minUpgradeFrom ?? '1.0.0',
    minDockerVersion: '24.0',
    db: { schemaVersion: 5, reversible: !r.contract, contract: r.contract ?? false },
    securityFix: r.securityFix ?? false,
    changelog: r.changelog ?? `Änderungen in ${r.version}`,
  });
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    feed.hits.push(path);
    const send = (status: number, body: string) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(body);
    };
    if (path === '/download/channels/stable.json') {
      const sorted = [...releases].sort((a, b) => (a.version < b.version ? 1 : -1));
      return send(
        200,
        JSON.stringify({
          schema: 1,
          channel: 'stable',
          updatedAt: '2026-12-19T00:00:00.000Z',
          latest: sorted[0]?.version,
          releases: sorted.map((r) => ({
            version: r.version,
            publishedAt: '2026-12-01T00:00:00.000Z',
            minUpgradeFrom: r.minUpgradeFrom ?? '1.0.0',
            securityFix: r.securityFix ?? false,
            contract: r.contract ?? false,
            manifestUrl: `${feed.url}/assets/${r.version}/release.json`,
            signatureUrl: `${feed.url}/assets/${r.version}/release.json.sig`,
          })),
        }),
      );
    }
    const match = /^\/assets\/([^/]+)\/(release\.json(?:\.sig)?)$/.exec(path);
    const release = releases.find((r) => r.version === match?.[1]);
    if (match && release) {
      return send(
        200,
        match[2] === 'release.json' ? JSON.stringify(manifestFor(release)) : SIGNATURE,
      );
    }
    return send(404, '{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  feed.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  feed.close = () => new Promise((resolve) => server.close(() => resolve()));
  return feed;
}
