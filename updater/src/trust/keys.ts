/**
 * Vertrauenswürdige Ed25519-Schlüssel (Plan B §3.3).
 *
 * - **Eingebettet:** `updater/keys/trusted-keys.json`, beim Bündeln fest in `ipamctl.mjs`
 *   übernommen. Für Test-Builds lässt sich die Liste zur Build-Zeit ersetzen
 *   (`IPAM_TRUSTED_KEYS_JSON` → esbuild-`define`, siehe build.mjs) – nie zur Laufzeit.
 * - **Rotiert:** `nextKeys` eines gültig signierten, erfolgreich installierten Releases werden
 *   in `state/trusted-keys.json` übernommen (Schlüsselwechsel, vom alten Schlüssel signiert).
 */
import { createPublicKey, type KeyObject } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { publicKeySchema, type PublicKey } from '@zorma-ipam/updater-contract';
import embeddedFile from '../../keys/trusted-keys.json' with { type: 'json' };
import { writeJsonAtomic } from '../fsutil';

export const trustedKeySchema = publicKeySchema.extend({
  /** Schlüssel gilt nur bis zu diesem Zeitpunkt (abgelaufene Schlüssel werden ignoriert). */
  validUntil: z.iso.datetime().optional(),
});
export type TrustedKey = z.infer<typeof trustedKeySchema>;

export const trustedKeyFileSchema = z.object({
  comment: z.string().optional(),
  keys: z.array(trustedKeySchema).max(16),
});

declare const __IPAM_TRUSTED_KEYS__: string | undefined;

function loadEmbedded(): TrustedKey[] {
  const raw: unknown =
    typeof __IPAM_TRUSTED_KEYS__ === 'string' ? JSON.parse(__IPAM_TRUSTED_KEYS__) : embeddedFile;
  return trustedKeyFileSchema.parse(raw).keys;
}

export const EMBEDDED_KEYS: readonly TrustedKey[] = Object.freeze(loadEmbedded());

/** DER-Präfix eines Ed25519-SPKI (RFC 8410) – davor gehängt an die 32 Rohbytes. */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function ed25519KeyObject(keyBase64: string): KeyObject {
  const raw = Buffer.from(keyBase64, 'base64');
  if (raw.length !== 32) throw new Error('Ed25519-Schlüssel muss 32 Byte lang sein');
  return createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  });
}

/** Rohbytes (Base64) eines Ed25519-Public-Keys – Gegenstück zu `ed25519KeyObject`. */
export function rawPublicKeyBase64(key: KeyObject): string {
  const der = key.export({ format: 'der', type: 'spki' });
  return Buffer.from(der.subarray(der.length - 32)).toString('base64');
}

export async function readRotatedKeys(file: string): Promise<TrustedKey[]> {
  try {
    return trustedKeyFileSchema.parse(JSON.parse(await readFile(file, 'utf8'))).keys;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** Eingebettete + rotierte Schlüssel, ohne Dubletten. */
export async function loadTrustedKeys(rotatedFile: string): Promise<TrustedKey[]> {
  const all = [...EMBEDDED_KEYS, ...(await readRotatedKeys(rotatedFile))];
  const seen = new Set<string>();
  return all.filter((k) => (seen.has(k.key) ? false : (seen.add(k.key), true)));
}

/** Übernimmt `nextKeys` eines verifizierten Releases (Schlüsselwechsel). */
export async function persistNextKeys(
  rotatedFile: string,
  nextKeys: readonly PublicKey[],
): Promise<void> {
  if (nextKeys.length === 0) return;
  const existing = await readRotatedKeys(rotatedFile);
  const merged = [...existing];
  for (const k of nextKeys)
    if (!merged.some((m) => m.key === k.key)) merged.push({ id: k.id, key: k.key });
  await writeJsonAtomic(rotatedFile, { keys: merged.slice(-16) }, 0o644);
}
