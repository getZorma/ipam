/**
 * Release-Werkzeuge (AP-B9): Manifest erzeugen, Ed25519-signieren, prüfen, Kanal-Index pflegen.
 * Reine Funktionen ohne Netzwerk – die CLI (`release.ts`) und die Tests verwenden sie.
 *
 * Vertrauenskette (Plan B §3.3): Signiert werden die exakten Bytes von `release.json`
 * ({@link serializeManifest}); der Updater verifiziert diese Bytes mit den eingebetteten
 * Public Keys. Der private Schlüssel existiert nur im geschützten GitHub-Environment
 * `release-signing` (Secret `RELEASE_SIGNING_KEY`).
 */
import { createPrivateKey, createPublicKey, type KeyObject, sign, verify } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  type ChannelIndex,
  type ChannelRelease,
  type Channel,
  MANIFEST_SCHEMA_VERSION,
  type PublicKey,
  type ReleaseManifest,
  channelIndexSchema,
  channelOf,
  compareVersions,
  publicKeySchema,
  releaseManifestSchema,
  versionSchema,
} from '@zorma-ipam/updater-contract';

export const CONTRACT_MARKER = /^\s*--\s*ipam:contract\b/m;

/** `v1.2.3` → stable, `v1.2.3-beta.4` → beta. */
export function parseTag(tag: string): { version: string; channel: Channel } {
  const version = tag.replace(/^v/, '');
  if (!versionSchema.safeParse(version).success) {
    throw new Error(`Ungültiger Release-Tag: ${tag} (erwartet vX.Y.Z oder vX.Y.Z-beta.N)`);
  }
  return { version, channel: channelOf(version) };
}

// --- Datenbank-Angaben aus dem Migrationsverzeichnis ---------------------------------------

export interface DbInfo {
  schemaVersion: number;
  reversible: boolean;
  contract: boolean;
}

/**
 * `schemaVersion` = Anzahl der Migrationen (migrate-Vertrag). `contract`, sobald eine
 * Migration seit `previousSchemaVersion` die Markierung `-- ipam:contract` trägt; Contract-
 * Releases sind nicht per Images rückrollbar (`reversible = false`).
 */
export function deriveDbInfo(drizzleDir: string, previousSchemaVersion = 0): DbInfo {
  const files = readdirSync(drizzleDir)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
  const contract = files
    .slice(previousSchemaVersion)
    .some((f) => CONTRACT_MARKER.test(readFileSync(join(drizzleDir, f), 'utf8')));
  return { schemaVersion: files.length, contract, reversible: !contract };
}

// --- Manifest -------------------------------------------------------------------------------

export interface ManifestInput {
  version: string;
  images: ReleaseManifest['images'];
  minUpgradeFrom: string;
  minDockerVersion?: string;
  db: DbInfo;
  securityFix?: boolean;
  changelog: string;
  publishedAt?: Date;
  nextKeys?: PublicKey[];
}

export function buildManifest(input: ManifestInput): ReleaseManifest {
  const manifest: ReleaseManifest = {
    schema: MANIFEST_SCHEMA_VERSION,
    version: input.version,
    channel: channelOf(input.version),
    publishedAt: (input.publishedAt ?? new Date()).toISOString(),
    images: input.images,
    minUpgradeFrom: input.minUpgradeFrom,
    minDockerVersion: input.minDockerVersion ?? '24.0',
    db: input.db,
    securityFix: input.securityFix ?? false,
    changelog: input.changelog,
    ...(input.nextKeys?.length ? { nextKeys: input.nextKeys } : {}),
  };
  // Schema inkl. Registry-Allowlist und Digest-Pflicht (wirft bei Verstoß).
  const parsed = releaseManifestSchema.parse(manifest);
  if (compareVersions(parsed.minUpgradeFrom, parsed.version) > 0) {
    throw new Error('minUpgradeFrom darf nicht größer als die Version sein');
  }
  return parsed;
}

/** Kanonische Bytes: genau diese Datei wird signiert und veröffentlicht. */
export function serializeManifest(manifest: ReleaseManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

// --- Signatur -------------------------------------------------------------------------------

/** PEM (PKCS#8) oder Base64 der DER-Kodierung – so lässt sich das Secret einzeilig ablegen. */
export function loadPrivateKey(secret: string): KeyObject {
  const text = secret.trim();
  if (text.includes('BEGIN PRIVATE KEY')) return createPrivateKey(text);
  return createPrivateKey({ key: Buffer.from(text, 'base64'), format: 'der', type: 'pkcs8' });
}

/** Roher Ed25519-Public-Key (32 Byte) als Base64 – Format von `publicKeySchema`. */
export function publicKeyBase64(key: KeyObject): string {
  const pub = key.type === 'private' ? createPublicKey(key) : key;
  const x = pub.export({ format: 'jwk' }).x;
  if (!x) throw new Error('Kein Ed25519-Schlüssel');
  return Buffer.from(x, 'base64url').toString('base64');
}

function publicKeyObject(base64: string): KeyObject {
  const raw = Buffer.from(base64, 'base64');
  if (raw.length !== 32) throw new Error('Ed25519-Public-Key muss 32 Byte lang sein');
  return createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') },
    format: 'jwk',
  });
}

/** Detached-Signatur über die exakten Bytes, Base64 (88 Zeichen). */
export function signManifestBytes(bytes: string | Uint8Array, privateKey: KeyObject): string {
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Nur Ed25519-Schlüssel erlaubt');
  return sign(null, Buffer.from(bytes), privateKey).toString('base64');
}

/** Gültig, wenn irgendein Schlüssel der Liste die Signatur bestätigt. */
export function verifyManifestBytes(
  bytes: string | Uint8Array,
  signature: string,
  keys: readonly PublicKey[],
): { ok: true; keyId: string } | { ok: false } {
  const sig = Buffer.from(signature.trim(), 'base64');
  if (sig.length !== 64) return { ok: false };
  for (const key of keys) {
    if (verify(null, Buffer.from(bytes), publicKeyObject(key.key), sig)) {
      return { ok: true, keyId: key.id };
    }
  }
  return { ok: false };
}

/** Gesamtprüfung wie `ipamctl verify-manifest`: Signatur → Schema (inkl. Registry-Allowlist). */
export function verifyRelease(
  manifestRaw: string,
  signature: string,
  keys: readonly PublicKey[],
): { ok: true; manifest: ReleaseManifest; keyId: string } | { ok: false; reason: string } {
  const result = verifyManifestBytes(manifestRaw, signature, keys);
  if (!result.ok) return { ok: false, reason: 'manifest_signature_invalid' };
  let json: unknown;
  try {
    json = JSON.parse(manifestRaw);
  } catch {
    return { ok: false, reason: 'invalid_manifest' };
  }
  const parsed = releaseManifestSchema.safeParse(json);
  return parsed.success
    ? { ok: true, manifest: parsed.data, keyId: result.keyId }
    : { ok: false, reason: 'invalid_manifest' };
}

export function parsePublicKeys(json: string): PublicKey[] {
  return (JSON.parse(json) as unknown[]).map((entry) => publicKeySchema.parse(entry));
}

// --- Kanal-Index ----------------------------------------------------------------------------

export type ChannelIndexes = Record<Channel, ChannelIndex | null>;

export function releaseEntry(
  manifest: ReleaseManifest,
  urls: { manifestUrl: string; signatureUrl: string },
): ChannelRelease {
  return {
    version: manifest.version,
    publishedAt: manifest.publishedAt,
    minUpgradeFrom: manifest.minUpgradeFrom,
    securityFix: manifest.securityFix,
    contract: manifest.db.contract,
    ...urls,
  };
}

/**
 * Trägt ein Release in die Kanal-Indizes ein: ein Beta-Release nur in `beta`, ein stabiles in
 * `stable` **und** `beta` (Beta-Installationen nehmen beide, `checkUpgrade`). Doppelte Versionen
 * werden ersetzt, die Liste ist absteigend sortiert, `latest` ist die höchste Version.
 */
export function applyRelease(
  indexes: ChannelIndexes,
  entry: ChannelRelease,
  now: Date = new Date(),
): Record<Channel, ChannelIndex> {
  const targets: Channel[] = channelOf(entry.version) === 'stable' ? ['stable', 'beta'] : ['beta'];
  const result = {} as Record<Channel, ChannelIndex>;
  for (const channel of ['stable', 'beta'] as const) {
    const existing = indexes[channel];
    const releases = [...(existing?.releases ?? [])];
    if (targets.includes(channel)) {
      const at = releases.findIndex((r) => r.version === entry.version);
      if (at >= 0) releases[at] = entry;
      else releases.push(entry);
    }
    releases.sort((a, b) => compareVersions(b.version, a.version));
    const kept = releases.slice(0, 200);
    result[channel] = channelIndexSchema.parse({
      schema: MANIFEST_SCHEMA_VERSION,
      channel,
      updatedAt: now.toISOString(),
      latest: kept[0]?.version ?? entry.version,
      releases: kept,
    });
  }
  return result;
}

// --- Changelog ------------------------------------------------------------------------------

/**
 * Abschnitt `## [<version>]` bzw. `## <version>` aus `CHANGELOG.md`. Fehlt er, bricht der
 * Release ab – ein Update ohne Änderungsbeschreibung soll nie erscheinen.
 */
export function extractChangelog(markdown: string, version: string): string {
  const lines = markdown.split('\n');
  const heading = new RegExp(
    `^##\\s+\\[?v?${version.replace(/[.+*?^${}()|[\]\\]/g, '\\$&')}\\]?(\\s|$)`,
  );
  const start = lines.findIndex((l) => heading.test(l));
  if (start < 0) throw new Error(`CHANGELOG.md enthält keinen Abschnitt für ${version}`);
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  const body = lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join('\n')
    .trim();
  if (!body) throw new Error(`Der Changelog-Abschnitt für ${version} ist leer`);
  return body;
}

/**
 * Sicherheitsupdate? Ein Eintrag der Form `- [security] …` im Changelog-Abschnitt genügt – so
 * steht die Einstufung im Review (CHANGELOG.md), nicht in einer Commit-Nachricht.
 */
export function hasSecurityMarker(changelog: string): boolean {
  return /^\s*[-*]\s*\[security\]/im.test(changelog);
}
