import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  statusResponseSchema,
  jobDetailSchema,
  listJobsResponseSchema,
} from '@zorma-ipam/updater-contract';
import { UpdaterCore } from './core';
import { runJob } from './jobs/runner';
import { readLock } from './lock';
import {
  createTestEnv,
  installRelease,
  manifestFor,
  signedManifest,
  type TestEnv,
} from './testing/fakes';

const web = { via: 'web' as const, userId: 1, label: 'Anna Admin' };
let env: TestEnv;
let core: UpdaterCore;

beforeEach(async () => {
  env = await createTestEnv();
  core = new UpdaterCore(env.deps);
  await installRelease(env, manifestFor('1.2.0', {}, '2'));
});
afterEach(() => env.cleanup());

function update(version = '1.3.0', overrides = {}) {
  const s = signedManifest(manifestFor(version, overrides, '3'), env.key);
  return { manifest: s.raw, signature: s.signature, requestedBy: web };
}

describe('startUpdate', () => {
  it('verifiziert selbst und startet den Swarm-Job mit dem Updater-Image der Zielversion', async () => {
    const { jobId } = await core.startUpdate(update());
    expect(jobId).toMatch(/^upd-\d{8}T\d{6}Z-[a-z0-9]{6}$/);
    const spec = env.docker.callsOf('createJobService')[0]!.args[0] as {
      name: string;
      image: string;
      constraints: string[];
    };
    expect(spec.name).toBe(`ipam-job-${jobId}`);
    expect(spec.image).toBe(manifestFor('1.3.0', {}, '3').images.updater);
    expect(spec.constraints).toEqual(['node.role==manager']);
    expect((await readLock(env.deps.paths))?.jobId).toBe(jobId);
  });

  it('lehnt ab: fremder Auslöser, Signatur, Downgrade, laufender Job', async () => {
    await expect(
      core.startUpdate({ ...update(), requestedBy: { via: 'cli', userId: null, label: 'x' } }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      core.startUpdate({ ...update(), signature: update('1.4.0').signature }),
    ).rejects.toMatchObject({ code: 'manifest_signature_invalid' });
    await expect(core.startUpdate(update('1.1.0'))).rejects.toMatchObject({
      code: 'version_not_newer',
    });
    await expect(
      core.startUpdate(update('1.5.0', { minUpgradeFrom: '1.3.0' })),
    ).rejects.toMatchObject({ code: 'upgrade_path_violation' });
    expect(env.docker.callsOf('createJobService')).toHaveLength(0);

    const { jobId } = await core.startUpdate(update());
    await expect(core.startUpdate(update('1.4.0'))).rejects.toMatchObject({
      code: 'busy',
      jobId,
      httpStatus: 409,
    });
    await expect(core.startBackup({ requestedBy: web })).rejects.toMatchObject({ code: 'busy' });
  });

  it('schließt den Job sauber ab, wenn der Swarm-Job nicht angelegt werden kann', async () => {
    env.docker.createJobService = async () => {
      throw new Error('no such image');
    };
    const { jobId } = await core.startUpdate(update());
    const detail = await core.getJob(jobId);
    expect(detail).toMatchObject({ status: 'failed' });
    expect(await readLock(env.deps.paths)).toBeNull();
  });
});

describe('status, Jobs, Events', () => {
  it('liefert vertragskonforme Antworten', async () => {
    const before = statusResponseSchema.parse(await core.status());
    expect(before).toMatchObject({
      version: '1.2.0',
      state: 'idle',
      previousVersion: null,
      rollback: { available: false },
    });

    const { jobId } = await core.startUpdate(update());
    expect((await core.status()).state).toBe('busy');
    await runJob(env.deps, jobId);

    const after = statusResponseSchema.parse(await core.status());
    expect(after).toMatchObject({
      version: '1.3.0',
      state: 'idle',
      previousVersion: '1.2.0',
      rollback: { available: true, method: 'images' },
    });
    expect(after.lastJob).toMatchObject({ id: jobId, status: 'succeeded' });
    expect(after.lastBackupAt).not.toBeNull();

    jobDetailSchema.parse(await core.getJob(jobId));
    expect(listJobsResponseSchema.parse(await core.listJobs()).jobs[0]!.id).toBe(jobId);
    const page = await core.jobEvents(jobId, { since: 3 });
    expect(page.events[0]!.seq).toBe(4);
    expect(page.done).toBe(true);
    expect(page.lastSeq).toBe(page.events.at(-1)!.seq);
    expect((await core.jobEvents(jobId, { since: page.lastSeq, wait: 2 })).events).toEqual([]);
    await expect(core.getJob('upd-20200101T000000Z-zzzzzz')).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

describe('Backups und Rollback', () => {
  it('begrenzt manuelle Backups (rate_limited)', async () => {
    const { jobId } = await core.startBackup({ requestedBy: web });
    await runJob(env.deps, jobId);
    await expect(core.startBackup({ requestedBy: web })).rejects.toMatchObject({
      code: 'rate_limited',
    });
    env.clock.now += 6 * 60_000;
    await expect(core.startBackup({ requestedBy: web })).resolves.toHaveProperty('jobId');
  });

  it('Rollback nur auf die angezeigte Vorversion', async () => {
    await expect(
      core.rollback({ requestedBy: web, expectedPreviousVersion: '1.1.0' }),
    ).rejects.toMatchObject({ code: 'rollback_unavailable' });
    const { jobId } = await core.startUpdate(update());
    await runJob(env.deps, jobId);
    await expect(
      core.rollback({ requestedBy: web, expectedPreviousVersion: '1.1.0' }),
    ).rejects.toMatchObject({ code: 'rollback_unavailable' });
    const { jobId: rbk } = await core.rollback({
      requestedBy: web,
      expectedPreviousVersion: '1.2.0',
    });
    expect(rbk).toMatch(/^rbk-/);
    const spec = env.docker.callsOf('createJobService').at(-1)!.args[0] as { image: string };
    expect(spec.image).toBe(manifestFor('1.3.0', {}, '3').images.updater);
  });

  it('listet nur Metadaten', async () => {
    const { jobId } = await core.startBackup({ requestedBy: web });
    await runJob(env.deps, jobId);
    const { backups } = await core.listBackups();
    expect(backups).toHaveLength(1);
    expect(Object.keys(backups[0]!)).not.toContain('path');
  });
});
