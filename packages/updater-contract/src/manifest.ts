/**
 * Release-Manifest (`release.json`) und Kanal-Index (`channels/<kanal>.json`) – Plan B §3.3.
 *
 * Vertrauenskette: Das Manifest ist Ed25519-signiert (detached, `release.json.sig`, Base64).
 * Signiert werden die exakten Bytes der Datei – das Manifest wird deshalb überall als
 * unveränderter Text weitergereicht (`manifestRaw`) und erst nach der Signaturprüfung geparst.
 * Der Updater verifiziert selbst; Web-App und `setup.sh` sind nur Boten.
 */
import { z } from 'zod';
import { channelSchema, compareVersions, versionSchema } from './version';

export const MANIFEST_SCHEMA_VERSION = 1;
export const MANIFEST_FILENAME = 'release.json';
export const MANIFEST_SIGNATURE_FILENAME = 'release.json.sig';

/** Öffentliche Images des Projekts. */
export const IMAGE_REGISTRY_PREFIX = 'ghcr.io/getzorma/ipam-';

/** Dienste des Stacks, deren Image das Manifest per Digest festlegt. */
export const IMAGE_SERVICES = ['app', 'updater', 'proxy', 'mariadb'] as const;
export type ImageService = (typeof IMAGE_SERVICES)[number];

/**
 * Registry-Allowlist (der Updater lehnt alles andere ab):
 * eigene Images `ghcr.io/getzorma/ipam-*`, dazu die offiziellen Images von Caddy und MariaDB.
 */
export const IMAGE_ALLOWLIST: readonly RegExp[] = [
  /^ghcr\.io\/getzorma\/ipam-[a-z0-9][a-z0-9-]*$/,
  /^docker\.io\/library\/(caddy|mariadb)$/,
];

const DIGEST_REF = /^([a-z0-9][a-z0-9./-]*[a-z0-9])@sha256:([a-f0-9]{64})$/;

/** Image-Referenz mit Digest (`repo@sha256:…`) – Tags sind nicht erlaubt. */
export const imageRefSchema = z
  .string()
  .regex(DIGEST_REF, { message: 'image_ref_must_be_pinned_by_digest' })
  .refine(
    (ref) => {
      const repo = DIGEST_REF.exec(ref)?.[1] ?? '';
      return IMAGE_ALLOWLIST.some((allowed) => allowed.test(repo));
    },
    { message: 'registry_not_allowed' },
  );

export const publicKeySchema = z.object({
  /** Kurzname, z. B. `2026-primary`, `2026-offline`. */
  id: z.string().min(1).max(64),
  /** Ed25519-Public-Key, Base64 (32 Byte roh). */
  key: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
});
export type PublicKey = z.infer<typeof publicKeySchema>;

export const releaseManifestSchema = z.strictObject({
  schema: z.literal(MANIFEST_SCHEMA_VERSION),
  version: versionSchema,
  channel: channelSchema,
  publishedAt: z.iso.datetime(),
  images: z.strictObject({
    app: imageRefSchema,
    updater: imageRefSchema,
    proxy: imageRefSchema,
    mariadb: imageRefSchema,
  }),
  /** Älteste Version, von der direkt auf diese aktualisiert werden darf. */
  minUpgradeFrom: versionSchema,
  /** z. B. `24.0.0`. */
  minDockerVersion: z.string().regex(/^\d+\.\d+(\.\d+)?$/),
  db: z.strictObject({
    /** Schemaversion nach der Migration (= Anzahl Migrationen, siehe migrate-Vertrag). */
    schemaVersion: z.number().int().nonnegative(),
    /** `true`: Rollback genügt durch Zurücksetzen der Images (Schema bleibt). */
    reversible: z.boolean(),
    /** `true`: Contract-Release – Rollback nur per Restore des Pre-Update-Backups. */
    contract: z.boolean(),
  }),
  securityFix: z.boolean(),
  /** Markdown; die Web-App zeigt es sanitisiert an. */
  changelog: z.string().max(100_000),
  /** Schlüsselwechsel: vom bisherigen Schlüssel signierte Nachfolger. */
  nextKeys: z.array(publicKeySchema).max(4).optional(),
});
export type ReleaseManifest = z.infer<typeof releaseManifestSchema>;

/** Eintrag im Kanal-Index. */
export const channelReleaseSchema = z.strictObject({
  version: versionSchema,
  publishedAt: z.iso.datetime(),
  minUpgradeFrom: versionSchema,
  securityFix: z.boolean(),
  contract: z.boolean(),
  /** Absolute HTTPS-URLs der Release-Assets. */
  manifestUrl: z.url(),
  signatureUrl: z.url(),
});
export type ChannelRelease = z.infer<typeof channelReleaseSchema>;

/** `channels/<kanal>.json` – nicht signiert; maßgeblich ist immer das signierte Manifest. */
export const channelIndexSchema = z.strictObject({
  schema: z.literal(MANIFEST_SCHEMA_VERSION),
  channel: channelSchema,
  updatedAt: z.iso.datetime(),
  /** Neueste Version des Kanals. */
  latest: versionSchema,
  /** Absteigend nach Version. */
  releases: z.array(channelReleaseSchema).max(200),
});
export type ChannelIndex = z.infer<typeof channelIndexSchema>;

export type UpgradeCheck =
  | { ok: true }
  | {
      ok: false;
      reason: 'not_newer' | 'upgrade_path_violation' | 'channel_mismatch';
    };

/**
 * Regeln, die Updater, Web-App und `setup.sh` identisch anwenden:
 * Zielversion > aktuelle Version, `minUpgradeFrom` ≤ aktuelle Version, Kanal passt
 * (stable-Installationen nehmen nur stable; beta nimmt beide).
 */
export function checkUpgrade(
  current: { version: string; channel: 'stable' | 'beta' },
  target: Pick<ReleaseManifest, 'version' | 'channel' | 'minUpgradeFrom'>,
): UpgradeCheck {
  if (current.channel === 'stable' && target.channel !== 'stable') {
    return { ok: false, reason: 'channel_mismatch' };
  }
  if (compareVersions(target.version, current.version) <= 0) {
    return { ok: false, reason: 'not_newer' };
  }
  if (compareVersions(target.minUpgradeFrom, current.version) > 0) {
    return { ok: false, reason: 'upgrade_path_violation' };
  }
  return { ok: true };
}

/**
 * Update-Pfad über Zwischenversionen (z. B. 1.2 → 1.3 → 1.5), `null` wenn keiner existiert.
 * `releases` = Einträge des Kanal-Index.
 */
export function planUpgradePath(
  currentVersion: string,
  targetVersion: string,
  releases: readonly Pick<ChannelRelease, 'version' | 'minUpgradeFrom'>[],
): string[] | null {
  const sorted = [...releases].sort((a, b) => compareVersions(a.version, b.version));
  const path: string[] = [];
  let at = currentVersion;
  while (compareVersions(at, targetVersion) < 0) {
    // Weitester direkt erreichbarer Schritt, der das Ziel nicht überschreitet.
    const next = sorted
      .filter(
        (r) =>
          compareVersions(r.version, at) > 0 &&
          compareVersions(r.version, targetVersion) <= 0 &&
          compareVersions(r.minUpgradeFrom, at) <= 0,
      )
      .at(-1);
    if (!next) return null;
    path.push(next.version);
    at = next.version;
  }
  return path.at(-1) === targetVersion ? path : null;
}
