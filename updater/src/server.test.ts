import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  HMAC_HEADER_NONCE,
  HMAC_HEADER_SIGNATURE,
  HMAC_HEADER_TIMESTAMP,
  signRequest,
  updaterErrorResponseSchema,
  type UpdaterApi,
} from '@zorma-ipam/updater-contract';
import { UpdaterError } from './errors';
import { NonceCache, createUpdaterServer, matchRoute } from './server';

const SECRET = 'x'.repeat(48);
const JOB = 'upd-20261219T101500Z-ab12cd';

const calls: { name: string; args: unknown[] }[] = [];
let failWith: Error | null = null;

const api: UpdaterApi = new Proxy({} as UpdaterApi, {
  get(_t, name: string) {
    return async (...args: unknown[]) => {
      calls.push({ name, args });
      if (failWith) throw failWith;
      if (name === 'startUpdate' || name === 'startBackup' || name === 'rollback')
        return { jobId: JOB };
      return { ok: name };
    };
  },
});

let server: Server;
let base: string;
let clock = new Date();

beforeAll(async () => {
  server = createUpdaterServer({ api, secret: SECRET, now: () => clock });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  calls.length = 0;
  failWith = null;
  clock = new Date();
});

async function call(
  method: string,
  path: string,
  body = '',
  options: {
    secret?: string;
    now?: Date;
    nonce?: string;
    headers?: Record<string, string>;
    sign?: boolean;
    signPath?: string;
  } = {},
) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...options.headers,
  };
  if (options.sign !== false) {
    Object.assign(
      headers,
      signRequest(
        options.secret ?? SECRET,
        { method, path: options.signPath ?? path, body },
        { now: options.now ?? clock, nonce: options.nonce },
      ),
    );
  }
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : body,
  });
  const json = (await res.json()) as unknown;
  return { status: res.status, json };
}

function code(json: unknown): string {
  return updaterErrorResponseSchema.parse(json).error.code;
}

const requestedBy = { via: 'web', userId: 1, label: 'Anna Admin' } as const;
const updateBody = JSON.stringify({
  manifest: '{"a":1}',
  signature: `${'A'.repeat(86)}==`,
  requestedBy,
});

describe('HMAC', () => {
  it('nimmt korrekt signierte Anfragen an', async () => {
    const res = await call('GET', '/v1/status');
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.name)).toEqual(['status']);
  });

  it('lehnt Anfragen ohne Signatur ab – auch für unbekannte Pfade (keine Pfad-Aufzählung)', async () => {
    expect(code((await call('GET', '/v1/status', '', { sign: false })).json)).toBe('unauthorized');
    const unknown = await call('GET', '/v1/admin/exec', '', { sign: false });
    expect(unknown.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('lehnt falsches Secret, manipulierten Pfad und manipulierten Körper ab', async () => {
    expect((await call('GET', '/v1/status', '', { secret: 'y'.repeat(48) })).status).toBe(401);
    expect((await call('GET', '/v1/jobs', '', { signPath: '/v1/status' })).status).toBe(401);
    const headers = signRequest(SECRET, { method: 'POST', path: '/v1/backups', body: '{}' });
    const res = await fetch(`${base}/v1/backups`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ requestedBy }),
    });
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('lehnt Zeitversatz über ±60 s ab', async () => {
    const past = new Date(clock.getTime() - 61_000);
    const future = new Date(clock.getTime() + 61_000);
    expect(code((await call('GET', '/v1/status', '', { now: past })).json)).toBe('timestamp_skew');
    expect(code((await call('GET', '/v1/status', '', { now: future })).json)).toBe(
      'timestamp_skew',
    );
    expect(
      (await call('GET', '/v1/status', '', { now: new Date(clock.getTime() - 59_000) })).status,
    ).toBe(200);
  });

  it('erkennt Replays (gleiche Nonce, gleiche Signatur)', async () => {
    const headers = signRequest(
      SECRET,
      { method: 'POST', path: '/v1/backups', body: JSON.stringify({ requestedBy }) },
      { now: clock },
    );
    const send = () =>
      fetch(`${base}/v1/backups`, {
        method: 'POST',
        headers: { ...headers },
        body: JSON.stringify({ requestedBy }),
      });
    expect((await send()).status).toBe(202);
    const replay = await send();
    expect(replay.status).toBe(401);
    expect(code(await replay.json())).toBe('replay_detected');
    expect(calls.filter((c) => c.name === 'startBackup')).toHaveLength(1);
  });

  it('verwirft zu kurze Nonces und unvollständige Header', async () => {
    expect((await call('GET', '/v1/status', '', { nonce: 'kurz' })).status).toBe(401);
    const headers = signRequest(SECRET, { method: 'GET', path: '/v1/status', body: '' });
    const res = await fetch(`${base}/v1/status`, {
      headers: {
        [HMAC_HEADER_TIMESTAMP]: headers[HMAC_HEADER_TIMESTAMP],
        [HMAC_HEADER_SIGNATURE]: headers[HMAC_HEADER_SIGNATURE],
      },
    });
    expect(res.status).toBe(401);
    expect(headers[HMAC_HEADER_NONCE]).toBeTruthy();
  });
});

describe('Nonce-Cache', () => {
  it('lässt jede Nonce nur einmal zu, vergisst sie nach Ablauf und lehnt bei Überlauf ab', () => {
    const cache = new NonceCache(1000, 2);
    expect(cache.checkAndRemember('a', 0)).toBe('ok');
    expect(cache.checkAndRemember('a', 500)).toBe('replay');
    expect(cache.checkAndRemember('b', 500)).toBe('ok');
    expect(cache.checkAndRemember('c', 600)).toBe('full');
    expect(cache.checkAndRemember('c', 1500)).toBe('ok');
    expect(cache.size).toBe(1);
  });
});

describe('Whitelist', () => {
  it('kennt genau die Routen des Vertrags', () => {
    expect(matchRoute('GET', '/v1/status')).toEqual({ name: 'status' });
    expect(matchRoute('GET', `/v1/jobs/${JOB}`)).toEqual({ name: 'getJob', jobId: JOB });
    expect(matchRoute('GET', `/v1/jobs/${JOB}/events`)).toEqual({ name: 'jobEvents', jobId: JOB });
    expect(matchRoute('POST', '/v1/updates')).toEqual({ name: 'startUpdate' });
    for (const [m, p] of [
      ['DELETE', '/v1/status'],
      ['POST', '/v1/status'],
      ['GET', '/v1/updates'],
      ['POST', '/v1/restore'],
      ['POST', '/v1/config'],
      ['POST', '/v1/exec'],
      ['GET', '/v1/jobs/../../etc/passwd'],
      ['GET', '/v1/jobs/upd-x'],
      ['GET', '/v1/status/'],
      ['PUT', '/v1/backups'],
    ] as const) {
      expect(matchRoute(m, p)).toBeNull();
    }
  });

  it('antwortet auf signierte, unbekannte Aktionen mit 404 und ruft nichts auf', async () => {
    for (const [m, p] of [
      ['POST', '/v1/restore'],
      ['POST', '/v1/exec'],
      ['DELETE', '/v1/backups'],
      ['GET', '/v1/jobs/..%2f..%2fetc'],
    ] as const) {
      const res = await call(m, p, m === 'GET' ? '' : '{}');
      expect(res.status).toBe(404);
    }
    expect(calls).toHaveLength(0);
  });

  it('lehnt zusätzliche Felder ab – keine freien Parameter für Images, Befehle, Mounts', async () => {
    const body = JSON.stringify({
      manifest: '{"a":1}',
      signature: `${'A'.repeat(86)}==`,
      requestedBy,
      image: 'evil/image:latest',
    });
    const res = await call('POST', '/v1/updates', body);
    expect(res.status).toBe(400);
    expect(code(res.json)).toBe('invalid_request');
    expect(
      (await call('POST', '/v1/backups', JSON.stringify({ requestedBy, mounts: ['/'] }))).status,
    ).toBe(400);
    expect((await call('POST', '/v1/rollback', JSON.stringify({ requestedBy }))).status).toBe(400);
    expect((await call('POST', '/v1/updates', 'kein json')).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('erlaubt Query-Parameter nur bei events und nur since/wait', async () => {
    expect((await call('GET', '/v1/status?debug=1')).status).toBe(400);
    expect((await call('GET', `/v1/jobs/${JOB}/events?since=3&wait=2`)).status).toBe(200);
    expect(calls.at(-1)).toEqual({ name: 'jobEvents', args: [JOB, { since: 3, wait: 2 }] });
    expect((await call('GET', `/v1/jobs/${JOB}/events?since=1&cmd=x`)).status).toBe(400);
    expect((await call('GET', `/v1/jobs/${JOB}/events?wait=999`)).status).toBe(400);
  });

  it('startet Update, Backup und Rollback mit 202', async () => {
    expect(await call('POST', '/v1/updates', updateBody)).toEqual({
      status: 202,
      json: { jobId: JOB },
    });
    expect((await call('POST', '/v1/backups', JSON.stringify({ requestedBy }))).status).toBe(202);
    expect(
      (
        await call(
          'POST',
          '/v1/rollback',
          JSON.stringify({ requestedBy, expectedPreviousVersion: '1.2.0' }),
        )
      ).status,
    ).toBe(202);
  });

  it('bildet fachliche Fehler auf Code und Status ab, ohne interne Details', async () => {
    failWith = new UpdaterError('busy', 'Es läuft bereits ein Job', { jobId: JOB });
    const busy = await call('POST', '/v1/updates', updateBody);
    expect(busy.status).toBe(409);
    expect(updaterErrorResponseSchema.parse(busy.json).error.jobId).toBe(JOB);

    failWith = new UpdaterError('manifest_signature_invalid', 'Signatur passt nicht');
    expect((await call('POST', '/v1/updates', updateBody)).status).toBe(403);

    failWith = new Error('ENOENT /opt/zorma-ipam/state/secret password=hunter2');
    const internal = await call('GET', '/v1/status');
    expect(internal.status).toBe(500);
    expect(JSON.stringify(internal.json)).not.toContain('hunter2');
    expect(JSON.stringify(internal.json)).not.toContain('/opt');
  });

  it('begrenzt die Körpergröße', async () => {
    const big = JSON.stringify({
      manifest: 'x'.repeat(600 * 1024),
      signature: `${'A'.repeat(86)}==`,
      requestedBy,
    });
    const res = await call('POST', '/v1/updates', big).catch(() => ({ status: 400, json: null }));
    expect(res.status).toBe(400);
  });
});

describe('Konfiguration', () => {
  it('verlangt ein ausreichend langes Token', () => {
    expect(() => createUpdaterServer({ api, secret: 'kurz' })).toThrow();
  });
});
