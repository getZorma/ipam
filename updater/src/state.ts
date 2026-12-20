/**
 * Zustandsdateien unter `<IPAM_HOME>/state/` (docs/contracts/ipamctl.md §4):
 * `current.json`, `previous.json`, `releases/<version>/`, `jobs/<jobId>.jsonl`, `job.lock`.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  MANIFEST_FILENAME,
  MANIFEST_SIGNATURE_FILENAME,
  installedReleaseSchema,
  jobIdSchema,
  versionSchema,
  type Channel,
  type InstalledRelease,
  type ReleaseManifest,
} from '@zorma-ipam/updater-contract';
import { readJsonFile, writeFileAtomic, writeJsonAtomic } from './fsutil';

export interface Paths {
  home: string;
  state: string;
  backups: string;
  config: string;
  jobs: string;
  releases: string;
  current: string;
  previous: string;
  lock: string;
  rotatedKeys: string;
}

export function pathsFor(home: string): Paths {
  const state = path.join(home, 'state');
  return {
    home,
    state,
    backups: path.join(home, 'backups'),
    config: path.join(home, 'config'),
    jobs: path.join(state, 'jobs'),
    releases: path.join(state, 'releases'),
    current: path.join(state, 'current.json'),
    previous: path.join(state, 'previous.json'),
    lock: path.join(state, 'job.lock'),
    rotatedKeys: path.join(state, 'trusted-keys.json'),
  };
}

/** Pfad eines Job-Journals – die ID wird gegen das Muster geprüft (kein Path-Traversal). */
export function journalPath(paths: Paths, jobId: string): string {
  return path.join(paths.jobs, `${jobIdSchema.parse(jobId)}.jsonl`);
}

export function requestPath(paths: Paths, jobId: string): string {
  return path.join(paths.jobs, `${jobIdSchema.parse(jobId)}.request.json`);
}

export function releaseDir(paths: Paths, version: string): string {
  return path.join(paths.releases, versionSchema.parse(version));
}

export async function readCurrent(paths: Paths): Promise<InstalledRelease | null> {
  return readJsonFile(paths.current, installedReleaseSchema);
}

export async function readPrevious(paths: Paths): Promise<InstalledRelease | null> {
  return readJsonFile(paths.previous, installedReleaseSchema);
}

export async function writeCurrent(paths: Paths, release: InstalledRelease): Promise<void> {
  await writeJsonAtomic(paths.current, installedReleaseSchema.parse(release));
}

export async function writePrevious(paths: Paths, release: InstalledRelease | null): Promise<void> {
  if (release === null) {
    await rm(paths.previous, { force: true });
    return;
  }
  await writeJsonAtomic(paths.previous, installedReleaseSchema.parse(release));
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export interface StoredRelease {
  manifestRaw: string;
  signature: string;
  stackFile: string;
}

/** Legt `releases/<version>/` an (idempotent): Stack-Datei, Manifest und Signatur unverändert. */
export async function storeRelease(
  paths: Paths,
  version: string,
  files: { manifestRaw: string; signature: string; stackYaml: string },
): Promise<StoredRelease> {
  const dir = releaseDir(paths, version);
  await mkdir(dir, { recursive: true });
  await writeFileAtomic(path.join(dir, MANIFEST_FILENAME), files.manifestRaw);
  await writeFileAtomic(path.join(dir, MANIFEST_SIGNATURE_FILENAME), `${files.signature}\n`);
  await writeFileAtomic(path.join(dir, 'stack.yml'), files.stackYaml);
  return {
    manifestRaw: files.manifestRaw,
    signature: files.signature,
    stackFile: path.join(dir, 'stack.yml'),
  };
}

export async function loadStoredRelease(
  paths: Paths,
  version: string,
): Promise<StoredRelease | null> {
  const dir = releaseDir(paths, version);
  try {
    const [manifestRaw, signature] = await Promise.all([
      readFile(path.join(dir, MANIFEST_FILENAME), 'utf8'),
      readFile(path.join(dir, MANIFEST_SIGNATURE_FILENAME), 'utf8'),
      readFile(path.join(dir, 'stack.yml'), 'utf8'),
    ]);
    return { manifestRaw, signature: signature.trim(), stackFile: path.join(dir, 'stack.yml') };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function listStoredVersions(paths: Paths): Promise<string[]> {
  try {
    const entries = await readdir(paths.releases, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && versionSchema.safeParse(e.name).success)
      .map((e) => e.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** `channel` ist der Kanal der Installation (beta-Installationen nehmen auch stable-Releases). */
export function installedFromManifest(
  manifest: ReleaseManifest,
  manifestRaw: string,
  channel: Channel,
  now: Date,
  schemaVersion = manifest.db.schemaVersion,
): InstalledRelease {
  return {
    version: manifest.version,
    channel,
    installedAt: now.toISOString(),
    manifestSha256: sha256Hex(manifestRaw),
    images: { ...manifest.images },
    schemaVersion,
  };
}
