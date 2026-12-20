/**
 * Web-Updater (AP-17, Plan B §3.7): Den Updater-Client erreicht nur ein Superadmin mit
 * Browser-Session und frischer Anmeldung. Die App reicht keine frei wählbaren Ziele durch –
 * die Eingabe ist auf Versionsnummern beschränkt („Whitelist“), Manifest und Images prüft der
 * Updater selbst (Signatur, Registry, Downgrade, Replay: `updater/src/trust/verify.test.ts`,
 * `updater/src/server.test.ts`, `updater/src/core.test.ts`).
 */
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getEnv } from '@/server/config/env';
import { API_ROUTES } from '@/server/contracts/api-routes';
import { rollbackInputSchema, startUpdateInputSchema } from '@/server/contracts/system';
import { wrapperMeta } from '@/server/http/wrappers';
import {
  ANONYMOUS,
  type AnyAction,
  type Subject,
  action,
  actionCode,
  ageReauth,
  api,
  refreshReauth,
  withBearer,
} from './support/harness';
import { type World, createWorld } from './support/world';
import { clearRateLimits } from '../integration/auth/support';

vi.mock('next/headers', async () =>
  (await import('../integration/auth/support')).nextHeadersMock(),
);

const repoRoot = path.resolve(import.meta.dirname, '../..');
const srcRoot = path.join(repoRoot, 'src');

let world: World;
let updateActions: Record<string, AnyAction>;
let token: string;

const updaterRoutes = API_ROUTES.filter((route) => route.path.startsWith('/admin/system/'));
const pathOf = (routePath: string) => routePath.replace('[id]', 'job-0000000000000000');

/** Gültige Eingaben – eine Ablehnung liegt dann am Akteur, nicht an der Eingabe. */
function bodyFor(routePath: string): unknown {
  if (routePath === '/admin/system/updates') return { version: '9.9.9', confirmVersion: '9.9.9' };
  if (routePath === '/admin/system/rollback') return { confirmVersion: '0.0.1' };
  return {};
}

beforeAll(async () => {
  world = await createWorld();
  updateActions = (await import('@/app/(staff)/admin/system/updates/actions')) as Record<
    string,
    AnyAction
  >;
  const account = (await import('@/app/(account)/account/security/actions')) as Record<
    string,
    AnyAction
  >;
  const created = await action(world.subjects.sa, account.createApiTokenAction!, {
    name: 'Updater-Versuch',
    scopes: [],
    readOnly: false,
    expiresInDays: 1,
  });
  expect(created.ok, JSON.stringify(created)).toBe(true);
  token = (created as { ok: true; data: { token: string } }).data.token;
});

describe('Routen des Web-Updaters', () => {
  it('die Routentabelle führt alle sieben als staff + nur Session + system.update', () => {
    expect(updaterRoutes.map((r) => `${r.method} ${r.path}`).sort()).toEqual(
      [
        'GET /admin/system/backups',
        'GET /admin/system/updates',
        'GET /admin/system/updates/jobs/[id]/stream',
        'GET /admin/system/version',
        'POST /admin/system/backups',
        'POST /admin/system/rollback',
        'POST /admin/system/updates',
      ].sort(),
    );
    for (const route of updaterRoutes) {
      expect(route.permission, route.path).toBe('system.update');
      expect(route.audience, route.path).toBe('staff');
      expect(route.sessionOnly, route.path).toBe(true);
    }
  });

  it('jede Rolle außer Superadmin: 403 – mit gültiger Eingabe und frischer Anmeldung', async () => {
    const others: Subject[] = [
      world.subjects.na,
      world.subjects.op,
      world.subjects.ro,
      world.subjects.opSiteB,
      world.subjects.aAdmin,
      world.subjects.aUser,
      world.subjects.aRead,
    ];
    for (const route of updaterRoutes) {
      for (const subject of others) {
        await refreshReauth(subject);
        const res = await api(subject, route.method, pathOf(route.path), {
          body: bodyFor(route.path),
        });
        expect(res.status, `${route.method} ${route.path} als ${subject.label}`).toBe(403);
        expect(res.code).toBe('forbidden');
      }
      const anonymous = await api(ANONYMOUS, route.method, pathOf(route.path), {
        body: bodyFor(route.path),
      });
      expect(anonymous.status).toBe(401);
    }
  });

  it('Superadmin per API-Token: 403 token_scope_insufficient', async () => {
    const bearer = withBearer(world.subjects.sa, token);
    for (const route of updaterRoutes) {
      const res = await api(bearer, route.method, pathOf(route.path), {
        body: bodyFor(route.path),
      });
      expect(res.status, `${route.method} ${route.path}`).toBe(403);
      expect(res.code).toBe('token_scope_insufficient');
    }
  });

  it('Superadmin mit alter Anmeldung: schreibende Routen verlangen Re-Auth (≤ 5 min)', async () => {
    const { sa } = world.subjects;
    await ageReauth(sa, 6);
    await clearRateLimits();
    for (const route of updaterRoutes.filter((r) => r.method === 'POST')) {
      const res = await api(sa, route.method, pathOf(route.path), { body: bodyFor(route.path) });
      expect(res.code, `${route.method} ${route.path}: ${res.text}`).toBe('reauth_required');
    }
    await refreshReauth(sa);
  });

  it('Kontrolle: Superadmin mit frischer Anmeldung erreicht den Dienst (Updater nicht erreichbar ⇒ kein 403)', async () => {
    const { sa } = world.subjects;
    await refreshReauth(sa);
    const res = await api(sa, 'POST', '/admin/system/updates', {
      body: { version: '9.9.9', confirmVersion: '9.9.9' },
    });
    expect([401, 403]).not.toContain(res.status);
    // Auch im Fehlerfall verlässt das HMAC-Secret die App nicht.
    const secret = getEnv().UPDATER_TOKEN;
    if (secret) expect(res.text).not.toContain(secret);
    expect(res.text).not.toMatch(/stack|at \w+ \(/i);
  });
});

describe('Server Actions des Web-Updaters', () => {
  it('alle verlangen system.update, Zielgruppe staff; schreibende zusätzlich Re-Auth', () => {
    const names = Object.keys(updateActions).sort();
    expect(names).toEqual([
      'checkNowAction',
      'rollbackAction',
      'startBackupAction',
      'startUpdateAction',
    ]);
    for (const name of names) {
      const meta = wrapperMeta(updateActions[name])!;
      expect(meta.permission, name).toBe('system.update');
      expect(meta.audience, name).toBe('staff');
    }
    for (const name of ['rollbackAction', 'startBackupAction', 'startUpdateAction']) {
      expect(wrapperMeta(updateActions[name])!.recentAuthMinutes, name).toBe(5);
    }
  });

  it('jede Rolle außer Superadmin: forbidden; Superadmin ohne Re-Auth: reauth_required', async () => {
    const inputs: Record<string, unknown> = {
      startUpdateAction: { version: '9.9.9', confirmVersion: '9.9.9' },
      rollbackAction: { confirmVersion: '0.0.1' },
      startBackupAction: {},
      checkNowAction: {},
    };
    for (const [name, input] of Object.entries(inputs)) {
      for (const subject of [
        world.subjects.na,
        world.subjects.op,
        world.subjects.ro,
        world.subjects.aAdmin,
      ]) {
        await refreshReauth(subject);
        expect(actionCode(await action(subject, updateActions[name]!, input)), name).toBe(
          'forbidden',
        );
      }
    }
    const { sa } = world.subjects;
    await ageReauth(sa, 6);
    // Backup und Rollback teilen sich ein Rate-Limit je Benutzer, das die Tests oben anzählen.
    await clearRateLimits();
    for (const name of ['startUpdateAction', 'rollbackAction', 'startBackupAction']) {
      expect(actionCode(await action(sa, updateActions[name]!, inputs[name])), name).toBe(
        'reauth_required',
      );
    }
    await refreshReauth(sa);
  });
});

describe('Eingabe-Whitelist: nur Versionsnummern, keine Ziele', () => {
  it('Update starten nimmt ausschließlich `version` + Bestätigung an', () => {
    expect(
      startUpdateInputSchema.safeParse({ version: '1.2.3', confirmVersion: '1.2.3' }).success,
    ).toBe(true);
    for (const extra of [
      { image: 'evil.example/ipam-app:latest' },
      { images: { app: 'evil.example/ipam-app@sha256:00' } },
      { manifestUrl: 'https://evil.example/release.json' },
      { manifest: '{}' },
      { signature: 'AAAA' },
      { registry: 'evil.example' },
      { channel: 'nightly' },
      { force: true },
      { skipBackup: true },
      { skipVerify: true },
      { command: 'rm -rf /' },
    ]) {
      const result = startUpdateInputSchema.safeParse({
        version: '1.2.3',
        confirmVersion: '1.2.3',
        ...extra,
      });
      expect(result.success, JSON.stringify(extra)).toBe(false);
    }
    for (const version of [
      'latest',
      '../../etc/passwd',
      'https://evil.example/x',
      '1.2.3; rm -rf /',
      '1.2.3\n9.9.9',
      'ghcr.io/x/y:1.2.3',
      '',
      '1.2',
    ]) {
      expect(
        startUpdateInputSchema.safeParse({ version, confirmVersion: version }).success,
        JSON.stringify(version),
      ).toBe(false);
    }
    expect(rollbackInputSchema.safeParse({ confirmVersion: '1.0.0', target: 'x' }).success).toBe(
      false,
    );
  });

  it('per API: zusätzliche Felder und freie Ziele ⇒ 400, nichts erreicht den Updater', async () => {
    const { sa } = world.subjects;
    await refreshReauth(sa);
    for (const body of [
      { version: '9.9.9', confirmVersion: '9.9.9', image: 'evil.example/app' },
      { version: '9.9.9', confirmVersion: '9.9.9', manifestUrl: 'https://evil.example/r.json' },
      { version: 'https://evil.example/r.json', confirmVersion: 'https://evil.example/r.json' },
      { version: 'latest', confirmVersion: 'latest' },
    ]) {
      const res = await api(sa, 'POST', '/admin/system/updates', { body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.code).toBe('validation_failed');
    }
  });
});

describe('statisch: Wer spricht mit dem Updater?', () => {
  const sources = globSync('**/*.{ts,tsx}', { cwd: srcRoot })
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => !/\.test\.tsx?$/.test(file))
    .map((file) => ({ file, source: readFileSync(path.join(srcRoot, file), 'utf8') }));

  it('den Updater-Client importieren nur der Update-Dienst und der SSE-Endpunkt', () => {
    const importers = sources
      .filter(({ file }) => !file.startsWith('server/updater-client/'))
      .filter(({ source }) => /from\s+['"][^'"]*updater-client[^'"]*['"]/.test(source))
      .map(({ file }) => file)
      .sort();
    expect(importers).toEqual([
      'app/api/admin/system/updates/jobs/[id]/stream/route.ts',
      'server/services/update.ts',
    ]);
  });

  it('das HMAC-Secret liest nur die Konfiguration und der Client', () => {
    const readers = sources
      .filter(({ source }) => /UPDATER_TOKEN/.test(source))
      .map(({ file }) => file)
      .sort();
    for (const file of readers) {
      expect(
        file === 'server/config/env.ts' ||
          file.startsWith('server/updater-client/') ||
          file === 'server/services/update.ts',
        file,
      ).toBe(true);
    }
    // … und niemals Client-Code.
    for (const { file, source } of sources) {
      if (/^\s*['"]use client['"]/m.test(source)) {
        expect(/UPDATER_TOKEN|updater-client/.test(source), file).toBe(false);
      }
    }
  });

  it('die App enthält keinen Docker-Zugriff', () => {
    for (const { file, source } of sources) {
      expect(
        /docker\.sock|dockerode|['"]node:child_process['"]|['"]child_process['"]/.test(source),
        file,
      ).toBe(false);
    }
  });
});
