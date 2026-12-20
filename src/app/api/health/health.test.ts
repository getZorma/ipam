import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { healthLiveSchema, healthReadySchema } from '@zorma-ipam/updater-contract/schemas';
import { ZodError } from 'zod';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
vi.mock('@/server/services/system-state', () => ({ systemStateService: { get } }));
// Die Wrapper ziehen Auth-Code nach (next/headers); für den Test genügt die Handler-Hülle.
vi.mock('@/server/http', () => ({
  publicApi: (_options: unknown, handler: () => Promise<unknown>) => async () => {
    const result = await handler();
    return result instanceof Response ? result : Response.json(result);
  },
}));

const dir = mkdtempSync(path.join(tmpdir(), 'ipam-health-'));
mkdirSync(path.join(dir, 'meta'));
writeFileSync(
  path.join(dir, 'meta', '_journal.json'),
  JSON.stringify({ entries: [{ tag: '0000_a' }, { tag: '0001_b' }] }),
);
process.env.IPAM_DRIZZLE_DIR = dir;
process.env.APP_VERSION = '1.2.0';

const { checkReadiness, resetReadinessCache } = await import('./_lib/readiness');
const live = await import('./live/route');
const ready = await import('./ready/route');

const meta = (schemaVersion: number, minAppVersion: string | null = '0.1.0') => ({
  schemaVersion,
  tag: null,
  minAppVersion,
  migratedAt: '2026-12-19T10:00:00.000Z',
});

function mockState(values: { schema_meta?: unknown; maintenance?: unknown }) {
  get.mockImplementation(async (key: 'schema_meta' | 'maintenance') => values[key] ?? null);
}

beforeEach(() => {
  get.mockReset();
  resetReadinessCache();
});

describe('GET /api/health/live', () => {
  it('antwortet ohne Datenbank mit ok', async () => {
    const response = await live.GET(new Request('http://x/api/health/live') as never, {
      params: Promise.resolve({}),
    });
    expect(response.status).toBe(200);
    expect(healthLiveSchema.parse(await response.json())).toEqual({ status: 'ok' });
    expect(get).not.toHaveBeenCalled();
  });
});

describe('GET /api/health/ready', () => {
  const call = () =>
    ready.GET(new Request('http://x/api/health/ready') as never, { params: Promise.resolve({}) });

  it('200, wenn Schema aktuell ist', async () => {
    mockState({ schema_meta: meta(2) });
    const response = await call();
    expect(response.status).toBe(200);
    const body = healthReadySchema.parse(await response.json());
    expect(body).toMatchObject({
      status: 'ok',
      version: '1.2.0',
      db: 'ok',
      schemaVersion: 2,
      expectedSchemaVersion: 2,
      schemaCompatible: true,
      maintenance: false,
    });
  });

  it('200 mit neuerem Schema (Expand-Regel) und Wartungsmodus-Hinweis', async () => {
    mockState({
      schema_meta: meta(3),
      maintenance: { enabled: true, since: '2026-12-19T10:00:00.000Z' },
    });
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ schemaCompatible: true, maintenance: true });
  });

  it('503 bei älterem Schema', async () => {
    mockState({ schema_meta: meta(1) });
    const response = await call();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: 'unavailable', schemaCompatible: false });
  });

  it('503 bei leerer Datenbank (kein schema_meta)', async () => {
    mockState({});
    const body = await (await call()).json();
    expect(body).toMatchObject({ status: 'unavailable', db: 'ok', schemaVersion: null });
  });

  it('503, wenn die App älter ist als minAppVersion', async () => {
    mockState({ schema_meta: meta(2, '1.3.0') });
    const response = await call();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ schemaCompatible: false });
  });

  it('503 mit db=error, wenn die Datenbank nicht antwortet', async () => {
    get.mockRejectedValue(new Error('ECONNREFUSED'));
    const response = await call();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ db: 'error', schemaVersion: null });
  });

  it('db=ok, aber inkompatibel bei unlesbarem schema_meta', async () => {
    get.mockRejectedValue(new ZodError([]));
    const report = await checkReadiness();
    expect(report).toMatchObject({ db: 'ok', schemaCompatible: false, status: 'unavailable' });
  });
});
