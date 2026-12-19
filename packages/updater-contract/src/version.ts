/** Versionsnummern: `X.Y.Z` (stable) oder `X.Y.Z-beta.N` (beta). */
import { z } from 'zod';

export const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/;

export const versionSchema = z.string().regex(VERSION_PATTERN, { message: 'invalid_version' });

export const CHANNELS = ['stable', 'beta'] as const;
export const channelSchema = z.enum(CHANNELS);
export type Channel = z.infer<typeof channelSchema>;

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  /** `null` = stabile Version. */
  beta: number | null;
}

export function parseVersion(version: string): ParsedVersion {
  const match = VERSION_PATTERN.exec(version);
  if (!match) throw new Error(`Ungültige Version: ${version}`);
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    beta: match[4] === undefined ? null : Number(match[4]),
  };
}

/** < 0: a älter als b · 0: gleich · > 0: a neuer als b. Beta liegt vor der stabilen Version. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.beta === pb.beta) return 0;
  if (pa.beta === null) return 1;
  if (pb.beta === null) return -1;
  return pa.beta - pb.beta;
}

/** Kanal, zu dem eine Version gehört (`vX.Y.Z-beta.N` → beta). */
export function channelOf(version: string): Channel {
  return parseVersion(version).beta === null ? 'stable' : 'beta';
}
