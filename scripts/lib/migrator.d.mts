import type { ConnectionOptions } from 'mysql2';

export declare const MIGRATIONS_TABLE: string;
export declare const LOCK_NAME: string;
export declare const SCHEMA_META_KEY: string;
export declare const DEFAULT_MIGRATIONS_DIR: string;
export declare const EXIT: Readonly<{
  OK: 0;
  MIGRATION_FAILED: 1;
  CONFIG: 2;
  LOCK_TIMEOUT: 3;
  SCHEMA_AHEAD: 4;
}>;

export declare class MigrationError extends Error {
  exitCode: number;
  constructor(message: string, exitCode: number, options?: { cause?: unknown });
}

export interface Migration {
  idx: number;
  tag: string;
  when: number;
  hash: string;
  statements: string[];
}

export interface MigrationStatus {
  /** Anzahl eingespielter Migrationen (0 = leere Datenbank). */
  schemaVersion: number;
  /** Anzahl der Migrationen, die diese App-Version kennt. */
  latestVersion: number;
  applied: string[];
  pending: string[];
  /** Die DB enthält Migrationen, die diese App-Version nicht kennt. */
  ahead: boolean;
  minAppVersion: string | null;
}

export interface Queryable {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query(sql: string, values?: unknown[]): Promise<[any, any]>;
}

export declare function readMigrations(dir?: string): Migration[];
export declare function readMinAppVersion(dir?: string): string | null;
export declare function getMigrationStatus(
  conn: Queryable,
  options?: { dir?: string },
): Promise<MigrationStatus>;
export declare function runMigrations(
  conn: Queryable,
  options?: {
    dir?: string;
    lockTimeoutSec?: number;
    log?: (line: string) => void;
    writeSchemaMeta?: boolean;
  },
): Promise<MigrationStatus & { newlyApplied: string[] }>;
export declare function seedBaseData(conn: Queryable): Promise<void>;
export declare function resolveDbConfig(
  env?: NodeJS.ProcessEnv,
  options?: { migrate?: boolean },
): ConnectionOptions;
