/**
 * Abhängigkeiten der Abläufe – in Produktion echte Implementierungen, in Tests Attrappen.
 */
import { readFile, statfs } from 'node:fs/promises';
import path from 'node:path';
import { AgeEncryptor, MariaDumpTool } from './backup/tools';
import type { DumpTool, Encryptor } from './backup/backup';
import type { Config } from './config';
import { mariaDatabaseFactory, type DatabaseFactory } from './db';
import { CliDockerClient, type DockerClient } from './docker/client';
import { fetchHealth, type HealthProbe } from './health';
import { pathsFor, type Paths } from './state';
import { loadTrustedKeys, type TrustedKey } from './trust/keys';
import { UPDATER_VERSION } from './version';

export interface Deps {
  config: Config;
  paths: Paths;
  docker: DockerClient;
  db: DatabaseFactory;
  dumpTool: DumpTool;
  encryptor: Encryptor | undefined;
  health: HealthProbe;
  trustedKeys: () => Promise<TrustedKey[]>;
  /** Stack-Datei aus dem Updater-Image (`/bundle/stack.yml`). */
  bundleStack: () => Promise<string>;
  freeBytes: (dir: string) => Promise<number>;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  updaterVersion: string;
  /** Netze, an die dieser Job-Container angebunden ist (`IPAM_JOB_NETWORKS`). */
  attachedNetworks: readonly string[];
  /** Image, mit dem dieser Prozess läuft (`IPAM_SELF_IMAGE`), falls bekannt. */
  selfImage: string | null;
}

export function realDeps(config: Config, env: NodeJS.ProcessEnv = process.env): Deps {
  return {
    config,
    paths: pathsFor(config.home),
    docker: new CliDockerClient({ env }),
    db: mariaDatabaseFactory(config.db),
    dumpTool: new MariaDumpTool(config.db),
    encryptor: new AgeEncryptor(),
    health: fetchHealth,
    trustedKeys: () => loadTrustedKeys(pathsFor(config.home).rotatedKeys),
    bundleStack: () => readFile(path.join(config.bundleDir, 'stack.yml'), 'utf8'),
    freeBytes: async (dir) => {
      const s = await statfs(dir);
      return Number(s.bavail) * Number(s.bsize);
    },
    now: () => new Date(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    updaterVersion: UPDATER_VERSION,
    attachedNetworks: (env.IPAM_JOB_NETWORKS ?? '').split(',').filter(Boolean),
    selfImage: env.IPAM_SELF_IMAGE ?? null,
  };
}
