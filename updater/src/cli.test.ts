import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IPAMCTL_COMMANDS, IPAMCTL_EXIT, statusResponseSchema } from '@zorma-ipam/updater-contract';
import { EXTRA_COMMANDS, UPDATER_VERSION, main, type CliIo } from './cli';
import {
  createTestEnv,
  installRelease,
  manifestFor,
  signedManifest,
  type TestEnv,
} from './testing/fakes';

let env: TestEnv;
let out: string[];
let err: string[];
const io: CliIo = { out: (l) => out.push(l), err: (l) => err.push(l) };
let files: string;

beforeEach(async () => {
  env = await createTestEnv();
  out = [];
  err = [];
  files = await mkdtemp(path.join(os.tmpdir(), 'ipamctl-cli-'));
});
afterEach(async () => {
  await env.cleanup();
  await rm(files, { recursive: true, force: true });
});

const run = (...argv: string[]) =>
  main([...argv, '--ipam-home', env.home], { io, env: {}, deps: () => env.deps });

async function manifestFiles(version: string, overrides = {}) {
  const s = signedManifest(manifestFor(version, overrides, '3'), env.key);
  const m = path.join(files, `release-${version}.json`);
  const sig = path.join(files, `release-${version}.json.sig`);
  await writeFile(m, s.raw);
  await writeFile(sig, `${s.signature}\n`);
  return ['--manifest', m, '--signature', sig];
}

describe('ipamctl', () => {
  it('kennt die Befehle des Vertrags und lehnt andere ab', async () => {
    expect(await main(['version'], { io })).toBe(IPAMCTL_EXIT.OK);
    expect(out).toEqual([UPDATER_VERSION]);
    expect(await main([], { io })).toBe(IPAMCTL_EXIT.USAGE);
    expect(await main(['format-disk'], { io })).toBe(IPAMCTL_EXIT.USAGE);
    expect(await main(['status', '--unknown-flag'], { io })).toBe(IPAMCTL_EXIT.USAGE);
    expect(EXTRA_COMMANDS).toEqual(['audit-purge']);
    expect(IPAMCTL_COMMANDS).toContain('job-run');
  });

  it('update ohne Manifest ⇒ USAGE; ohne Installation ⇒ USAGE', async () => {
    expect(await run('update')).toBe(IPAMCTL_EXIT.USAGE);
    expect(await run('update', ...(await manifestFiles('1.3.0')))).toBe(IPAMCTL_EXIT.USAGE);
  });

  it('verify-manifest: gültig ⇒ 0, gefälscht ⇒ 4 (JSON-Ausgabe)', async () => {
    expect(await run('verify-manifest', '--json', ...(await manifestFiles('1.3.0')))).toBe(
      IPAMCTL_EXIT.OK,
    );
    expect(JSON.parse(out.at(-1)!)).toMatchObject({
      ok: true,
      version: '1.3.0',
      keyId: 'test-primary',
    });

    const args = await manifestFiles('1.4.0');
    await writeFile(args[3]!, `${signedManifest(manifestFor('1.5.0'), env.key).signature}\n`);
    expect(await run('verify-manifest', '--json', ...args)).toBe(IPAMCTL_EXIT.MANIFEST_REJECTED);
    expect(JSON.parse(out.at(-1)!)).toMatchObject({
      ok: false,
      code: 'manifest_signature_invalid',
    });

    expect(
      await run('verify-manifest', '--current-version', '1.4.0', ...(await manifestFiles('1.3.0'))),
    ).toBe(IPAMCTL_EXIT.MANIFEST_REJECTED);
  });

  it('update: gleiche Version ⇒ NOOP, Downgrade ⇒ 4, laufender Job ⇒ 5, --dry-run ⇒ 0', async () => {
    await installRelease(env, manifestFor('1.2.0', {}, '2'));
    expect(await run('update', ...(await manifestFiles('1.2.0')))).toBe(IPAMCTL_EXIT.NOOP);
    expect(await run('update', ...(await manifestFiles('1.1.0')))).toBe(
      IPAMCTL_EXIT.MANIFEST_REJECTED,
    );
    expect(await run('update', '--dry-run', ...(await manifestFiles('1.3.0')))).toBe(
      IPAMCTL_EXIT.OK,
    );
    expect(env.docker.callsOf('createJobService')).toHaveLength(0);
    await writeFile(
      env.deps.paths.lock,
      JSON.stringify({
        jobId: 'bak-20261219T101500Z-aaaaaa',
        kind: 'backup',
        createdAt: new Date(env.clock.now).toISOString(),
      }),
    );
    const { Journal } = await import('./journal');
    const j = await Journal.open(env.deps.paths, 'bak-20261219T101500Z-aaaaaa');
    await j.append({
      type: 'job.started',
      kind: 'backup',
      fromVersion: null,
      toVersion: null,
      requestedBy: { via: 'cli', userId: null, label: 'x' },
    });
    expect(await run('update', ...(await manifestFiles('1.3.0')))).toBe(IPAMCTL_EXIT.BUSY);
  });

  it('update --inline führt den kompletten Ablauf aus und gibt das Journal als JSON aus', async () => {
    await installRelease(env, manifestFor('1.2.0', {}, '2'));
    expect(await run('update', '--inline', '--json', ...(await manifestFiles('1.3.0')))).toBe(
      IPAMCTL_EXIT.OK,
    );
    const events = out.map((l) => JSON.parse(l) as { type: string });
    expect(events[0]!.type).toBe('job.started');
    expect(events.at(-1)!.type).toBe('job.succeeded');

    expect(await run('status', '--json')).toBe(IPAMCTL_EXIT.OK);
    expect(statusResponseSchema.parse(JSON.parse(out.at(-1)!))).toMatchObject({
      version: '1.3.0',
      previousVersion: '1.2.0',
    });
  });

  it('update startet ohne --inline einen Swarm-Job und verfolgt ihn', async () => {
    await installRelease(env, manifestFor('1.2.0', {}, '2'));
    const { runJob } = await import('./jobs/runner');
    // Attrappe: Der „Swarm-Job“ führt job-run im selben Prozess aus.
    const create = env.docker.createJobService.bind(env.docker);
    env.docker.createJobService = async (spec) => {
      await create(spec);
      if (spec.args[0] === 'job-run') {
        await runJob(env.deps, spec.args[1]!);
        env.docker.services.get(spec.name)!.task = { state: 'complete', exitCode: 0, error: null };
      }
    };
    expect(await run('update', ...(await manifestFiles('1.3.0')))).toBe(IPAMCTL_EXIT.OK);
    expect(out.some((l) => l.includes('erfolgreich'))).toBe(true);
  });

  it('audit-purge: 0 Tage ⇒ NOOP, sonst Löschlauf', async () => {
    expect(await run('audit-purge')).toBe(IPAMCTL_EXIT.NOOP);
    expect(await run('audit-purge', '--days', '365', '--json')).toBe(IPAMCTL_EXIT.OK);
    expect(env.db.purged).toEqual([365]);
    expect(JSON.parse(out.at(-1)!)).toMatchObject({ ok: true, deleted: 7 });
    expect(await run('audit-purge', '--days', '-1')).toBe(IPAMCTL_EXIT.USAGE);
  });

  it('restore nur mit Dateinamen; rollback ohne Vorversion ⇒ USAGE', async () => {
    await installRelease(env, manifestFor('1.2.0', {}, '2'));
    expect(await run('restore')).toBe(IPAMCTL_EXIT.USAGE);
    expect(await run('rollback', '--inline')).toBe(IPAMCTL_EXIT.USAGE);
  });
});
