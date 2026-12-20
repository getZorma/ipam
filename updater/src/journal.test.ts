import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseJournalLine } from '@zorma-ipam/updater-contract';
import { Journal, listJobIds, summarizeJob } from './journal';
import { clearRegisteredSecrets, registerSecret } from './redact';
import { pathsFor, type Paths } from './state';

const JOB = 'upd-20261219T101500Z-ab12cd';
const requestedBy = { via: 'cli' as const, userId: null, label: 'root' };
let dir: string;
let paths: Paths;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'ipamctl-journal-'));
  paths = pathsFor(dir);
});
afterEach(async () => {
  clearRegisteredSecrets();
  await rm(dir, { recursive: true, force: true });
});

describe('Journal', () => {
  it('schreibt gültige JSONL-Zeilen mit fortlaufender seq', async () => {
    const j = await Journal.open(paths, JOB);
    await j.append({
      type: 'job.started',
      kind: 'update',
      fromVersion: '1.2.0',
      toVersion: '1.3.0',
      requestedBy,
    });
    await j.append({ type: 'step.started', step: 'preflight' });
    await j.append({ type: 'step.succeeded', step: 'preflight' });
    const lines = (await readFile(j.file, 'utf8')).trim().split('\n');
    expect(lines.map((l) => parseJournalLine(l).seq)).toEqual([1, 2, 3]);
    expect(parseJournalLine(lines[0]!)).toMatchObject({ jobId: JOB, type: 'job.started' });
  });

  it('setzt nach einem Neustart die Zählung fort und verwirft eine abgebrochene Zeile', async () => {
    const j = await Journal.open(paths, JOB);
    await j.append({
      type: 'job.started',
      kind: 'update',
      fromVersion: '1.2.0',
      toVersion: '1.3.0',
      requestedBy,
    });
    await j.append({ type: 'step.started', step: 'preflight' });
    await appendFile(j.file, '{"seq":3,"ts":"2026-12-19T10:1'); // Absturz mitten im Schreiben

    const resumed = await Journal.open(paths, JOB);
    expect(resumed.lastSeq).toBe(2);
    await resumed.append({ type: 'step.succeeded', step: 'preflight' });
    const lines = (await readFile(resumed.file, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines.map((l) => parseJournalLine(l).seq)).toEqual([1, 2, 3]);
    expect(resumed.stepOutcome('preflight')?.type).toBe('step.succeeded');
  });

  it('nimmt nach dem Abschluss keine Ereignisse mehr an', async () => {
    const j = await Journal.open(paths, JOB);
    await j.append({
      type: 'job.started',
      kind: 'backup',
      fromVersion: null,
      toVersion: null,
      requestedBy,
    });
    await j.append({ type: 'job.succeeded' });
    await expect(j.log('info', 'zu spät')).rejects.toThrow();
  });

  it('schreibt nie Secrets ins Journal', async () => {
    registerSecret('S3cr3t-DB-Passw0rd');
    const j = await Journal.open(paths, JOB);
    await j.append({
      type: 'job.started',
      kind: 'update',
      fromVersion: null,
      toVersion: null,
      requestedBy,
    });
    await j.log('error', 'mysql://ipam_migrate:S3cr3t-DB-Passw0rd@mariadb/ipam abgelehnt');
    await j.log('error', 'password=hunter22 token: abc123def');
    await j.append({
      type: 'step.failed',
      step: 'migrate',
      error: 'Access denied using S3cr3t-DB-Passw0rd',
    });
    const text = await readFile(j.file, 'utf8');
    expect(text).not.toContain('S3cr3t-DB-Passw0rd');
    expect(text).not.toContain('hunter22');
    expect(text).not.toContain('abc123def');
  });

  it('weist ungültige Job-IDs ab (kein Path-Traversal)', async () => {
    await expect(Journal.open(paths, '../../etc/passwd')).rejects.toThrow();
  });
});

describe('summarizeJob', () => {
  it('leitet Status, Schritte und aktuellen Schritt ab', async () => {
    const j = await Journal.open(paths, JOB);
    await j.append({
      type: 'job.started',
      kind: 'update',
      fromVersion: '1.2.0',
      toVersion: '1.3.0',
      requestedBy,
    });
    await j.append({ type: 'step.started', step: 'preflight' });
    await j.append({ type: 'step.succeeded', step: 'preflight' });
    await j.append({ type: 'step.started', step: 'pull_images' });
    let detail = summarizeJob(j.events)!;
    expect(detail.status).toBe('running');
    expect(detail.currentStep).toBe('pull_images');
    expect(detail.steps.map((s) => s.step)).toEqual([
      'preflight',
      'pull_images',
      'maintenance_on',
      'backup',
      'migrate',
      'deploy',
      'verify',
      'finalize',
    ]);
    expect(detail.steps[0]!.status).toBe('succeeded');
    expect(detail.steps[2]!.status).toBe('pending');

    await j.append({ type: 'step.failed', step: 'pull_images', error: 'kein Netz' });
    await j.append({ type: 'job.failed', error: 'pull_images: kein Netz', clean: true });
    detail = summarizeJob(j.events)!;
    expect(detail).toMatchObject({ status: 'failed', error: 'pull_images: kein Netz', lastSeq: 6 });
    expect(detail.finishedAt).not.toBeNull();
  });

  it('nimmt Schritte des Fehlerpfads in die Liste auf', async () => {
    const j = await Journal.open(paths, JOB);
    await j.append({
      type: 'job.started',
      kind: 'update',
      fromVersion: '1.2.0',
      toVersion: '1.3.0',
      requestedBy,
    });
    await j.append({ type: 'step.started', step: 'restore_db' });
    await j.append({ type: 'step.succeeded', step: 'restore_db' });
    await j.append({ type: 'job.rolled_back', method: 'restore', error: 'migrate kaputt' });
    const detail = summarizeJob(j.events)!;
    expect(detail.status).toBe('rolled_back');
    expect(detail.steps.at(-1)).toMatchObject({ step: 'restore_db', status: 'succeeded' });
  });

  it('listet Jobs neueste zuerst', async () => {
    for (const id of [
      'bak-20261219T090000Z-aaaaaa',
      'upd-20261219T101500Z-ab12cd',
      'rbk-20261218T101500Z-zzzzzz',
    ]) {
      const j = await Journal.open(paths, id);
      await j.append({
        type: 'job.started',
        kind: 'backup',
        fromVersion: null,
        toVersion: null,
        requestedBy,
      });
    }
    expect(await listJobIds(paths)).toEqual([
      'upd-20261219T101500Z-ab12cd',
      'bak-20261219T090000Z-aaaaaa',
      'rbk-20261218T101500Z-zzzzzz',
    ]);
  });
});
