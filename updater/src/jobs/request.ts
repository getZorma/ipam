/**
 * Vorbereiteter Job `state/jobs/<jobId>.request.json` – geschrieben vom Auslöser (CLI bzw.
 * Updater-API), gelesen von `ipamctl job-run <jobId>` im Swarm-Job. Enthält keine Secrets.
 */
import { z } from 'zod';
import {
  JOB_KINDS,
  requestedBySchema,
  versionSchema,
  type JobKind,
} from '@zorma-ipam/updater-contract';
import { readJsonFile, writeJsonAtomic } from '../fsutil';
import { requestPath, type Paths } from '../state';

const base = { requestedBy: requestedBySchema, createdAt: z.iso.datetime() };

export const jobRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('update'),
    manifest: z.string(),
    signature: z.string(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('install'),
    manifest: z.string(),
    signature: z.string(),
  }),
  z.strictObject({ ...base, kind: z.literal('backup') }),
  z.strictObject({
    ...base,
    kind: z.literal('rollback'),
    expectedPreviousVersion: versionSchema.nullable(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('restore'),
    file: z.string().regex(/^[A-Za-z0-9._-]+$/),
    identityFile: z.string().nullable(),
  }),
]);
export type JobRequest = z.infer<typeof jobRequestSchema>;

/** Kürzel der Job-ID je Art (docs/contracts/ipamctl.md §3). */
export const JOB_ID_PREFIX: Readonly<Record<JobKind, string>> = {
  install: 'ins',
  update: 'upd',
  backup: 'bak',
  rollback: 'rbk',
  restore: 'rst',
};

export function isJobKind(value: string): value is JobKind {
  return (JOB_KINDS as readonly string[]).includes(value);
}

export async function writeJobRequest(
  paths: Paths,
  jobId: string,
  request: JobRequest,
): Promise<void> {
  await writeJsonAtomic(requestPath(paths, jobId), jobRequestSchema.parse(request), 0o640);
}

export async function readJobRequest(paths: Paths, jobId: string): Promise<JobRequest | null> {
  return readJsonFile(requestPath(paths, jobId), jobRequestSchema);
}
