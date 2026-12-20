import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { channelIndexSchema, releaseManifestSchema } from '@zorma-ipam/updater-contract';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyRelease,
  buildManifest,
  deriveDbInfo,
  extractChangelog,
  hasSecurityMarker,
  loadPrivateKey,
  parseTag,
  publicKeyBase64,
  releaseEntry,
  serializeManifest,
  signManifestBytes,
  verifyManifestBytes,
  verifyRelease,
} from '../../../scripts/ci/release-lib';

const DIGEST = `sha256:${'a'.repeat(64)}`;
const images = {
  app: `ghcr.io/getzorma/ipam-app@${DIGEST}`,
  updater: `ghcr.io/getzorma/ipam-updater@${DIGEST}`,
  proxy: `docker.io/library/caddy@${DIGEST}`,
  mariadb: `docker.io/library/mariadb@${DIGEST}`,
};
const db = { schemaVersion: 2, reversible: true, contract: false };
const manifest = (version = '1.3.0', extra: Partial<Parameters<typeof buildManifest>[0]> = {}) =>
  buildManifest({
    version,
    images,
    minUpgradeFrom: '1.0.0',
    db,
    changelog: '- etwas',
    publishedAt: new Date('2026-12-19T10:00:00Z'),
    ...extra,
  });

function keypair() {
  const { privateKey } = generateKeyPairSync('ed25519');
  return { privateKey, key: { id: 'test', key: publicKeyBase64(privateKey) } };
}

describe('Tag → Version, Kanal', () => {
  it('erkennt stable und beta, lehnt anderes ab', () => {
    expect(parseTag('v1.2.3')).toEqual({ version: '1.2.3', channel: 'stable' });
    expect(parseTag('v1.2.3-beta.4')).toEqual({ version: '1.2.3-beta.4', channel: 'beta' });
    for (const bad of ['1.2', 'v1.2.3-rc.1', 'vx', 'v01.2.3']) {
      expect(() => parseTag(bad), bad).toThrow();
    }
  });
});

describe('Manifest', () => {
  it('besteht das Schema des Vertragspakets und wird deterministisch serialisiert', () => {
    const m = manifest();
    expect(releaseManifestSchema.safeParse(m).success).toBe(true);
    expect(m.channel).toBe('stable');
    expect(serializeManifest(m)).toBe(serializeManifest(manifest()));
    expect(serializeManifest(m).endsWith('}\n')).toBe(true);
  });

  it('Beta-Version ⇒ Kanal beta', () => {
    expect(manifest('1.3.0-beta.2').channel).toBe('beta');
  });

  it('lehnt Images ohne Digest, fremde Registries und Tags ab', () => {
    const build = (app: string) => () => manifest('1.3.0', { images: { ...images, app } });
    expect(build('ghcr.io/getzorma/ipam-app:1.3.0')).toThrow();
    expect(build(`ghcr.io/evil/ipam-app@${DIGEST}`)).toThrow();
    expect(build(`docker.io/library/nginx@${DIGEST}`)).toThrow();
  });

  it('minUpgradeFrom darf nicht über der Version liegen', () => {
    expect(() => manifest('1.3.0', { minUpgradeFrom: '1.4.0' })).toThrow(/minUpgradeFrom/);
  });
});

describe('Datenbank-Angaben aus drizzle/', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const migrations = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'drizzle-'));
    dirs.push(dir);
    mkdirSync(dir, { recursive: true });
    for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
    return dir;
  };

  it('schemaVersion = Anzahl der Migrationen; ohne Markierung reversibel', () => {
    const dir = migrations({ '0000_a.sql': 'x', '0001_b.sql': 'y', 'schema-meta.json': '{}' });
    expect(deriveDbInfo(dir)).toEqual({ schemaVersion: 2, reversible: true, contract: false });
  });

  it('Contract-Markierung nur in Migrationen nach dem Vorgänger-Release zählt', () => {
    const dir = migrations({
      '0000_a.sql': '-- ipam:contract\nDROP TABLE a;',
      '0001_b.sql': 'ALTER TABLE b ADD x int;',
      '0002_c.sql': '-- ipam:contract\nDROP TABLE b;',
    });
    expect(deriveDbInfo(dir, 1)).toEqual({ schemaVersion: 3, reversible: false, contract: true });
    expect(deriveDbInfo(dir, 3)).toEqual({ schemaVersion: 3, reversible: true, contract: false });
  });
});

describe('Ed25519-Signatur', () => {
  it('Rundreise: Signatur über die exakten Bytes besteht die Prüfung', () => {
    const { privateKey, key } = keypair();
    const bytes = serializeManifest(manifest());
    const signature = signManifestBytes(bytes, privateKey);
    expect(signature).toMatch(/^[A-Za-z0-9+/]{86}==$/); // Format von `startUpdateRequestSchema`
    expect(verifyManifestBytes(bytes, signature, [key])).toEqual({ ok: true, keyId: 'test' });
    const result = verifyRelease(bytes, signature, [key]);
    expect(result).toMatchObject({ ok: true, manifest: { version: '1.3.0' } });
  });

  it('jede Änderung der Bytes, ein fremder Schlüssel oder eine kaputte Signatur scheitern', () => {
    const { privateKey, key } = keypair();
    const other = keypair().key;
    const bytes = serializeManifest(manifest());
    const signature = signManifestBytes(bytes, privateKey);
    expect(verifyManifestBytes(`${bytes} `, signature, [key]).ok).toBe(false);
    expect(verifyManifestBytes(bytes.replace('1.3.0', '1.3.1'), signature, [key]).ok).toBe(false);
    expect(verifyManifestBytes(bytes, signature, [other]).ok).toBe(false);
    expect(verifyManifestBytes(bytes, 'AAAA', [key]).ok).toBe(false);
    expect(verifyRelease(bytes, signature, [other])).toEqual({
      ok: false,
      reason: 'manifest_signature_invalid',
    });
  });

  it('akzeptiert Primär- oder Reserveschlüssel', () => {
    const primary = keypair();
    const reserve = keypair();
    const bytes = serializeManifest(manifest());
    const signature = signManifestBytes(bytes, reserve.privateKey);
    expect(verifyManifestBytes(bytes, signature, [primary.key, reserve.key])).toMatchObject({
      ok: true,
    });
  });

  it('signiert nur Ed25519; liest das Secret als PEM oder Base64-DER', () => {
    const { privateKey, key } = keypair();
    const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    const der = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    for (const secret of [pem, der, `${der}\n`]) {
      const loaded = loadPrivateKey(secret);
      expect(publicKeyBase64(loaded)).toBe(key.key);
    }
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    expect(() => signManifestBytes('x', rsa)).toThrow(/Ed25519/);
  });

  it('ein gültig signiertes, aber schemawidriges Manifest wird abgelehnt', () => {
    const { privateKey, key } = keypair();
    const bytes = JSON.stringify({
      ...manifest(),
      images: { ...images, app: 'ghcr.io/evil/x@' + DIGEST },
    });
    const result = verifyRelease(bytes, signManifestBytes(bytes, privateKey), [key]);
    expect(result).toEqual({ ok: false, reason: 'invalid_manifest' });
  });
});

describe('Kanal-Index', () => {
  const entry = (version: string, extra: Partial<ReturnType<typeof releaseEntry>> = {}) => ({
    ...releaseEntry(manifest(version), {
      manifestUrl: `https://github.com/getZorma/ipam/releases/download/v${version}/release.json`,
      signatureUrl: `https://github.com/getZorma/ipam/releases/download/v${version}/release.json.sig`,
    }),
    ...extra,
  });
  const empty = { stable: null, beta: null };

  it('stabiles Release landet in stable und beta, Beta nur in beta', () => {
    const afterBeta = applyRelease(empty, entry('1.3.0-beta.1'));
    expect(afterBeta.stable.releases).toEqual([]);
    expect(afterBeta.beta.releases.map((r) => r.version)).toEqual(['1.3.0-beta.1']);

    const afterStable = applyRelease(afterBeta, entry('1.3.0'));
    expect(afterStable.stable.releases.map((r) => r.version)).toEqual(['1.3.0']);
    expect(afterStable.beta.releases.map((r) => r.version)).toEqual(['1.3.0', '1.3.0-beta.1']);
    expect(afterStable.stable.latest).toBe('1.3.0');
  });

  it('sortiert absteigend, ersetzt Duplikate und besteht das Schema', () => {
    let indexes = applyRelease(empty, entry('1.2.0'));
    indexes = applyRelease(indexes, entry('1.10.0'));
    indexes = applyRelease(indexes, entry('1.3.0'));
    indexes = applyRelease(indexes, entry('1.3.0', { securityFix: true }));
    expect(indexes.stable.releases.map((r) => r.version)).toEqual(['1.10.0', '1.3.0', '1.2.0']);
    expect(indexes.stable.releases[1]?.securityFix).toBe(true);
    expect(indexes.stable.latest).toBe('1.10.0');
    expect(channelIndexSchema.safeParse(indexes.stable).success).toBe(true);
    expect(channelIndexSchema.safeParse(indexes.beta).success).toBe(true);
  });
});

describe('Changelog', () => {
  const md = '# Changelog\n\n## [1.3.0] – 2026-12-19\n\n- Neu A\n- Neu B\n\n## [1.2.0]\n\n- Alt\n';
  it('liest den Abschnitt der Version', () => {
    expect(extractChangelog(md, '1.3.0')).toBe('- Neu A\n- Neu B');
    expect(extractChangelog(md, '1.2.0')).toBe('- Alt');
  });
  it('fehlender oder leerer Abschnitt bricht den Release ab', () => {
    expect(() => extractChangelog(md, '1.4.0')).toThrow(/keinen Abschnitt/);
    expect(() => extractChangelog('## 1.4.0\n\n## 1.3.0\n- x', '1.4.0')).toThrow(/leer/);
  });
});

describe('Sicherheitsupdate', () => {
  it('erkennt den Marker `- [security]` im Changelog', () => {
    expect(hasSecurityMarker('- [security] CVE-2026-1 behoben\n- Neu')).toBe(true);
    expect(hasSecurityMarker('* [Security] Fix')).toBe(true);
    expect(hasSecurityMarker('- Neu: Sicherheitsseite\n- kein [security] im Satz')).toBe(false);
  });
});
