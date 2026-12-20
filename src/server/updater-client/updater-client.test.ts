import {
  HMAC_HEADER_NONCE,
  HMAC_HEADER_SIGNATURE,
  HMAC_HEADER_TIMESTAMP,
  verifyRequest,
} from '@zorma-ipam/updater-contract';
import { describe, expect, it, vi } from 'vitest';
import { UpstreamUnavailableError, ValidationError } from '../errors';
import { UpdaterError, assertJobId, createUpdaterClient } from './index';

const SECRET = 'geheimes-updater-token';
const JOB = 'upd-20261219T101500Z-ab12cd';
const status = {
  version: '1.2.0',
  channel: 'stable',
  updaterVersion: '1.2.0',
  state: 'idle',
  currentJob: null,
  lastJob: null,
  previousVersion: null,
  rollback: { available: false, method: null },
  lastBackupAt: null,
};

function client(respond: (request: Request) => Response | Promise<Response>) {
  const calls: { request: Request; body: string }[] = [];
  const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const request = new Request(input, init);
    calls.push({ request, body: init?.body ? String(init.body) : '' });
    return respond(request);
  }) as unknown as typeof fetch;
  return {
    calls,
    api: createUpdaterClient({ baseUrl: 'http://updater:9000', token: SECRET, fetch: fetchMock }),
  };
}

describe('updaterClient – HMAC', () => {
  it('signiert jede Anfrage so, dass verifyRequest sie akzeptiert (Methode, Pfad inkl. Query, Body)', async () => {
    const { api, calls } = client(() => Response.json({ events: [], lastSeq: 0, done: false }));
    await api.jobEvents(JOB, { since: 12, wait: 5 });
    const { request } = calls[0]!;
    const url = new URL(request.url);
    const result = verifyRequest(
      SECRET,
      { method: 'GET', path: `${url.pathname}${url.search}`, body: '' },
      Object.fromEntries(request.headers),
    );
    expect(result.ok).toBe(true);
    expect(url.pathname + url.search).toBe(`/v1/jobs/${JOB}/events?since=12&wait=5`);
    for (const header of [HMAC_HEADER_TIMESTAMP, HMAC_HEADER_NONCE, HMAC_HEADER_SIGNATURE]) {
      expect(request.headers.get(header)).toBeTruthy();
    }
  });

  it('der Body fließt in die Signatur ein; falsches Secret oder manipulierter Body scheitern', async () => {
    const { api, calls } = client(() => Response.json({ jobId: JOB }, { status: 202 }));
    await api.startBackup({ requestedBy: { via: 'web', userId: 1, label: 'Admin' } });
    const { request, body } = calls[0]!;
    const headers = Object.fromEntries(request.headers);
    const signed = { method: 'POST', path: '/v1/backups' };
    expect(verifyRequest(SECRET, { ...signed, body }, headers).ok).toBe(true);
    expect(verifyRequest(SECRET, { ...signed, body: `${body} ` }, headers)).toMatchObject({
      ok: false,
      reason: 'bad_signature',
    });
    expect(verifyRequest('anderes-secret', { ...signed, body }, headers).ok).toBe(false);
  });

  it('verwendet pro Anfrage eine neue Nonce', async () => {
    const { api, calls } = client(() => Response.json(status));
    await api.status();
    await api.status();
    const nonces = calls.map((c) => c.request.headers.get(HMAC_HEADER_NONCE));
    expect(new Set(nonces).size).toBe(2);
  });

  it('ohne Token: upstream_unavailable und kein Netzwerkzugriff', async () => {
    const fetchMock = vi.fn();
    const api = createUpdaterClient({
      baseUrl: 'http://updater:9000',
      token: undefined,
      fetch: fetchMock as unknown as typeof fetch,
    });
    await expect(api.status()).rejects.toBeInstanceOf(UpstreamUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('updaterClient – Antworten', () => {
  it('prüft Antworten gegen den Vertrag', async () => {
    const { api } = client(() => Response.json({ unerwartet: true }));
    await expect(api.status()).rejects.toBeInstanceOf(UpstreamUnavailableError);
  });

  it('bildet Fehlerantworten auf UpdaterError ab (busy mit Job-ID)', async () => {
    const { api } = client(() =>
      Response.json(
        { error: { code: 'busy', message: 'Ein Job läuft', jobId: JOB } },
        { status: 409 },
      ),
    );
    const error = await api
      .rollback({
        requestedBy: { via: 'web', userId: 1, label: 'x' },
        expectedPreviousVersion: '1.1.0',
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UpdaterError);
    expect(error).toMatchObject({ code: 'busy', status: 409, jobId: JOB });
  });

  it('Netzwerkfehler ⇒ upstream_unavailable', async () => {
    const api = createUpdaterClient({
      baseUrl: 'http://updater:9000',
      token: SECRET,
      fetch: (async () => {
        throw new TypeError('connect ECONNREFUSED');
      }) as unknown as typeof fetch,
    });
    await expect(api.listJobs()).rejects.toBeInstanceOf(UpstreamUnavailableError);
  });
});

describe('Job-ID', () => {
  it('lässt nur das Format des Vertrags zu (keine Pfad-Einschleusung)', () => {
    expect(assertJobId(JOB)).toBe(JOB);
    for (const bad of ['../status', `${JOB}/../x`, 'upd-1', '', `${JOB}?x=1`]) {
      expect(() => assertJobId(bad)).toThrow(ValidationError);
    }
  });

  it('getJob/jobEvents verwerfen ungültige IDs vor dem Netzwerkzugriff', async () => {
    const { api, calls } = client(() => Response.json({}));
    await expect(api.getJob('../x')).rejects.toBeInstanceOf(ValidationError);
    await expect(api.jobEvents('../x')).rejects.toBeInstanceOf(ValidationError);
    expect(calls).toHaveLength(0);
  });
});
