/**
 * Manifest-Prüfung des Updaters (docs/contracts/ipamctl.md §5):
 * Signatur (exakte Bytes) → Schema → Registry-Allowlist → Versionspfad (`checkUpgrade`) →
 * Docker-Version. Das Manifest wird erst nach erfolgreicher Signaturprüfung geparst.
 */
import { verify as cryptoVerify } from 'node:crypto';
import {
  checkUpgrade,
  compareVersions,
  releaseManifestSchema,
  type Channel,
  type ImageService,
  type ReleaseManifest,
  type UpdaterErrorCode,
} from '@zorma-ipam/updater-contract';
import { sha256Hex } from '../state';
import { ed25519KeyObject, type TrustedKey } from './keys';

/** Erwartetes Repository je Dienst – strenger als die allgemeine Allowlist des Vertrags. */
export const SERVICE_REPOSITORIES: Readonly<Record<ImageService, string>> = {
  app: 'ghcr.io/getzorma/ipam-app',
  updater: 'ghcr.io/getzorma/ipam-updater',
  proxy: 'docker.io/library/caddy',
  mariadb: 'docker.io/library/mariadb',
};

/** Zukünftige Zeitstempel bis zu dieser Abweichung werden toleriert (Uhrenversatz). */
const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;

export interface VerifyInput {
  manifestRaw: string;
  signature: string;
  keys: readonly TrustedKey[];
  /**
   * Installierter Stand für den Versionspfad; `null` = Erstinstallation (nur Kanalprüfung gegen
   * `channel`); `undefined` = keine Versionsprüfung (z. B. `verify-manifest` in CI).
   */
  current?: { version: string; channel: Channel } | null;
  /** Kanal der Installation (nur bei `current === null` relevant). */
  channel?: Channel;
  /** Server-Version der Docker Engine; ohne Angabe keine Prüfung. */
  dockerVersion?: string;
  now?: Date;
}

export type VerifyOutcome =
  | { ok: true; manifest: ReleaseManifest; keyId: string; sha256: string }
  | { ok: false; code: UpdaterErrorCode; message: string };

const SIGNATURE_PATTERN = /^[A-Za-z0-9+/]{86}==$/;

function reject(code: UpdaterErrorCode, message: string): VerifyOutcome {
  return { ok: false, code, message };
}

/** Lose Versionsvergleich für Docker (`29.1.2`, `24.0`, `27.3.1-ce`). */
export function compareLooseVersion(a: string, b: string): number {
  const parse = (v: string) => (v.match(/^\d+(?:\.\d+)*/)?.[0] ?? '0').split('.').map(Number);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function verifySignature(
  manifestRaw: string,
  signature: string,
  keys: readonly TrustedKey[],
  now: Date = new Date(),
): { ok: true; keyId: string } | { ok: false; message: string } {
  const sig = signature.trim();
  if (!SIGNATURE_PATTERN.test(sig))
    return { ok: false, message: 'Signatur hat kein gültiges Format' };
  const usable = keys.filter((k) => !k.validUntil || Date.parse(k.validUntil) > now.getTime());
  if (usable.length === 0) {
    return { ok: false, message: 'Keine gültigen vertrauenswürdigen Schlüssel vorhanden' };
  }
  const bytes = Buffer.from(manifestRaw, 'utf8');
  const sigBytes = Buffer.from(sig, 'base64');
  for (const key of usable) {
    let ok = false;
    try {
      ok = cryptoVerify(null, bytes, ed25519KeyObject(key.key), sigBytes);
    } catch {
      ok = false;
    }
    if (ok) return { ok: true, keyId: key.id };
  }
  return { ok: false, message: 'Signatur passt zu keinem vertrauenswürdigen Schlüssel' };
}

export function verifyManifest(input: VerifyInput): VerifyOutcome {
  const now = input.now ?? new Date();

  // 1. Signatur über die exakten Bytes – vor jedem Parsen.
  const sig = verifySignature(input.manifestRaw, input.signature, input.keys, now);
  if (!sig.ok) return reject('manifest_signature_invalid', sig.message);

  // 2. Schema.
  let json: unknown;
  try {
    json = JSON.parse(input.manifestRaw);
  } catch {
    return reject('invalid_manifest', 'Manifest ist kein gültiges JSON');
  }
  const parsed = releaseManifestSchema.safeParse(json);
  if (!parsed.success) {
    const unpinned = parsed.error.issues.some(
      (i) => i.message === 'image_ref_must_be_pinned_by_digest',
    );
    const registry = parsed.error.issues.find((i) => i.message === 'registry_not_allowed');
    if (registry && !unpinned)
      return reject(
        'registry_not_allowed',
        `Image aus nicht erlaubter Registry: ${registry.path.join('.')}`,
      );
    const first = parsed.error.issues[0];
    return reject(
      'invalid_manifest',
      `Manifest ungültig: ${first?.path.join('.') ?? ''} ${first?.message ?? ''}`.trim(),
    );
  }
  const manifest = parsed.data;

  // 3. Registry-Allowlist je Dienst.
  for (const [service, repo] of Object.entries(SERVICE_REPOSITORIES) as [ImageService, string][]) {
    const ref = manifest.images[service];
    if (ref.slice(0, ref.indexOf('@')) !== repo) {
      return reject('registry_not_allowed', `Image für ${service} muss aus ${repo} stammen`);
    }
  }

  if (Date.parse(manifest.publishedAt) > now.getTime() + MAX_FUTURE_SKEW_MS) {
    return reject('invalid_manifest', 'publishedAt liegt in der Zukunft');
  }
  if (compareVersions(manifest.minUpgradeFrom, manifest.version) > 0) {
    return reject('invalid_manifest', 'minUpgradeFrom ist neuer als die Version selbst');
  }

  // 4. Versionspfad und Kanal.
  if (input.current) {
    const check = checkUpgrade(input.current, manifest);
    if (!check.ok) {
      const code: UpdaterErrorCode =
        check.reason === 'not_newer' ? 'version_not_newer' : check.reason;
      const messages: Record<typeof check.reason, string> = {
        not_newer: `Version ${manifest.version} ist nicht neuer als ${input.current.version}`,
        upgrade_path_violation: `Update von ${input.current.version} auf ${manifest.version} erfordert mindestens ${manifest.minUpgradeFrom}`,
        channel_mismatch: `Release aus Kanal ${manifest.channel} passt nicht zum Kanal ${input.current.channel}`,
      };
      return reject(code, messages[check.reason]);
    }
  } else if (input.current === null) {
    const channel = input.channel ?? 'stable';
    if (channel === 'stable' && manifest.channel !== 'stable') {
      return reject(
        'channel_mismatch',
        `Release aus Kanal ${manifest.channel} passt nicht zum Kanal stable`,
      );
    }
  }

  // 5. Docker-Version.
  if (
    input.dockerVersion !== undefined &&
    compareLooseVersion(input.dockerVersion, manifest.minDockerVersion) < 0
  ) {
    return reject(
      'docker_version_too_old',
      `Docker ${input.dockerVersion} ist älter als die benötigte Version ${manifest.minDockerVersion}`,
    );
  }

  return { ok: true, manifest, keyId: sig.keyId, sha256: sha256Hex(input.manifestRaw) };
}
