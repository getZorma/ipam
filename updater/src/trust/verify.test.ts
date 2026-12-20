import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { manifestFor, signRaw, signedManifest, signingKey } from '../testing/fakes';
import { EMBEDDED_KEYS, loadTrustedKeys, persistNextKeys, readRotatedKeys } from './keys';
import { compareLooseVersion, verifyManifest, verifySignature } from './verify';

const key = signingKey('primary');
const now = new Date('2026-12-19T10:00:00Z');
const current = { version: '1.2.0', channel: 'stable' as const };

function verify(
  manifest = manifestFor('1.3.0'),
  opts: Partial<Parameters<typeof verifyManifest>[0]> = {},
) {
  const signed = signedManifest(manifest, key);
  return verifyManifest({
    manifestRaw: signed.raw,
    signature: signed.signature,
    keys: [key.trusted],
    current,
    now,
    ...opts,
  });
}

describe('Signatur', () => {
  it('akzeptiert ein korrekt signiertes Manifest', () => {
    const result = verify();
    expect(result).toMatchObject({ ok: true, keyId: 'primary' });
    if (result.ok) expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('lehnt eine gefälschte Signatur (fremder Schlüssel) ab', () => {
    const forger = signingKey('forger');
    const signed = signedManifest(manifestFor('1.3.0'), forger);
    expect(
      verifyManifest({
        manifestRaw: signed.raw,
        signature: signed.signature,
        keys: [key.trusted],
        current,
        now,
      }),
    ).toMatchObject({
      ok: false,
      code: 'manifest_signature_invalid',
    });
  });

  it('prüft die exakten Bytes – schon ein Leerzeichen bricht die Signatur', () => {
    const signed = signedManifest(manifestFor('1.3.0'), key);
    const tampered = signed.raw.replace('"version": "1.3.0"', '"version":  "1.3.0"');
    expect(tampered).not.toBe(signed.raw);
    expect(
      verifyManifest({
        manifestRaw: tampered,
        signature: signed.signature,
        keys: [key.trusted],
        current,
        now,
      }),
    ).toMatchObject({
      ok: false,
      code: 'manifest_signature_invalid',
    });
  });

  it('lehnt ein inhaltlich verändertes Manifest mit alter Signatur ab (Image getauscht)', () => {
    const signed = signedManifest(manifestFor('1.3.0'), key);
    const swapped = signed.raw.replace(
      /ipam-app@sha256:[a-f0-9]{64}/,
      `ipam-app@sha256:${'e'.repeat(64)}`,
    );
    expect(
      verifyManifest({
        manifestRaw: swapped,
        signature: signed.signature,
        keys: [key.trusted],
        current,
        now,
      }).ok,
    ).toBe(false);
  });

  it('ignoriert abgelaufene Schlüssel', () => {
    const expired = signingKey('old', '2026-12-15T00:00:00Z');
    const signed = signedManifest(manifestFor('1.3.0'), expired);
    const result = verifyManifest({
      manifestRaw: signed.raw,
      signature: signed.signature,
      keys: [expired.trusted],
      current,
      now,
    });
    expect(result).toMatchObject({ ok: false, code: 'manifest_signature_invalid' });
    // Vor Ablauf war derselbe Schlüssel gültig.
    expect(
      verifyManifest({
        manifestRaw: signed.raw,
        signature: signed.signature,
        keys: [expired.trusted],
        current,
        now: new Date('2026-12-10T00:00:00Z'),
      }).ok,
    ).toBe(true);
  });

  it('akzeptiert die Offline-Reserve neben dem Primärschlüssel', () => {
    const reserve = signingKey('offline');
    const signed = signedManifest(manifestFor('1.3.0'), reserve);
    expect(
      verifyManifest({
        manifestRaw: signed.raw,
        signature: signed.signature,
        keys: [key.trusted, reserve.trusted],
        current,
        now,
      }),
    ).toMatchObject({ ok: true, keyId: 'offline' });
  });

  it('lehnt ohne vertrauenswürdige Schlüssel und bei kaputtem Signaturformat ab', () => {
    const signed = signedManifest(manifestFor('1.3.0'), key);
    expect(verifySignature(signed.raw, signed.signature, [], now)).toMatchObject({ ok: false });
    expect(verifySignature(signed.raw, 'abc', [key.trusted], now)).toMatchObject({ ok: false });
    expect(verifySignature(signed.raw, `${'A'.repeat(86)}==`, [key.trusted], now)).toMatchObject({
      ok: false,
    });
  });

  it('parst das Manifest erst nach der Signaturprüfung', () => {
    const raw = '{"schema": 1, kaputt';
    expect(
      verifyManifest({
        manifestRaw: raw,
        signature: signRaw(raw, signingKey()),
        keys: [key.trusted],
        current,
        now,
      }),
    ).toMatchObject({
      code: 'manifest_signature_invalid',
    });
    expect(
      verifyManifest({
        manifestRaw: raw,
        signature: signRaw(raw, key),
        keys: [key.trusted],
        current,
        now,
      }),
    ).toMatchObject({
      code: 'invalid_manifest',
    });
  });
});

describe('Schema und Registry-Allowlist', () => {
  it('lehnt Images aus fremden Registries ab', () => {
    const m = manifestFor('1.3.0');
    m.images.app = `docker.io/evil/ipam-app@sha256:${'a'.repeat(64)}`;
    expect(verify(m)).toMatchObject({ ok: false, code: 'registry_not_allowed' });
  });

  it('lehnt vertauschte Dienste ab (App-Image aus dem Updater-Repository)', () => {
    const m = manifestFor('1.3.0');
    m.images.app = m.images.updater;
    expect(verify(m)).toMatchObject({ ok: false, code: 'registry_not_allowed' });
    const m2 = manifestFor('1.3.0');
    m2.images.proxy = `docker.io/library/mariadb@sha256:${'a'.repeat(64)}`;
    expect(verify(m2)).toMatchObject({ ok: false, code: 'registry_not_allowed' });
  });

  it('verlangt Digests statt Tags', () => {
    const m = manifestFor('1.3.0');
    (m.images as Record<string, string>).app = 'ghcr.io/getzorma/ipam-app:latest';
    expect(verify(m)).toMatchObject({ ok: false, code: 'invalid_manifest' });
  });

  it('lehnt unbekannte Felder und Zeitstempel weit in der Zukunft ab', () => {
    expect(verify({ ...manifestFor('1.3.0'), extra: 1 } as never)).toMatchObject({
      code: 'invalid_manifest',
    });
    expect(verify(manifestFor('1.3.0', { publishedAt: '2027-06-01T00:00:00.000Z' }))).toMatchObject(
      { code: 'invalid_manifest' },
    );
    expect(verify(manifestFor('1.3.0', { minUpgradeFrom: '1.4.0' }))).toMatchObject({
      code: 'invalid_manifest',
    });
  });
});

describe('Versionspfad, Kanal, Docker', () => {
  it('lehnt ein Downgrade bzw. eine ältere Version ab', () => {
    expect(verify(manifestFor('1.1.0'))).toMatchObject({ ok: false, code: 'version_not_newer' });
  });

  it('lehnt die bereits installierte Version ab', () => {
    expect(verify(manifestFor('1.2.0'))).toMatchObject({ ok: false, code: 'version_not_newer' });
  });

  it('erzwingt Zwischenversionen (minUpgradeFrom)', () => {
    expect(verify(manifestFor('1.5.0', { minUpgradeFrom: '1.3.0' }))).toMatchObject({
      ok: false,
      code: 'upgrade_path_violation',
    });
    expect(verify(manifestFor('1.5.0', { minUpgradeFrom: '1.2.0' })).ok).toBe(true);
  });

  it('stable-Installationen nehmen keine beta-Releases', () => {
    expect(verify(manifestFor('1.3.0-beta.1'))).toMatchObject({
      ok: false,
      code: 'channel_mismatch',
    });
    expect(
      verify(manifestFor('1.3.0-beta.1'), { current: { version: '1.2.0', channel: 'beta' } }).ok,
    ).toBe(true);
    // Erstinstallation: Kanal aus der Konfiguration.
    expect(verify(manifestFor('1.3.0-beta.1'), { current: null, channel: 'stable' })).toMatchObject(
      { code: 'channel_mismatch' },
    );
    expect(verify(manifestFor('1.3.0-beta.1'), { current: null, channel: 'beta' }).ok).toBe(true);
  });

  it('prüft die Docker-Version', () => {
    expect(
      verify(manifestFor('1.3.0', { minDockerVersion: '30.0' }), { dockerVersion: '29.1.2' }),
    ).toMatchObject({
      code: 'docker_version_too_old',
    });
    expect(
      verify(manifestFor('1.3.0', { minDockerVersion: '24.0.0' }), { dockerVersion: '29.1.2' }).ok,
    ).toBe(true);
    expect(compareLooseVersion('24.0', '24.0.0')).toBe(0);
    expect(compareLooseVersion('27.3.1-ce', '27.10')).toBeLessThan(0);
  });

  it('prüft ohne Installationsstand nur Signatur, Schema und Registry (CI)', () => {
    expect(
      verify(manifestFor('0.9.0', { minUpgradeFrom: '0.1.0' }), { current: undefined }).ok,
    ).toBe(true);
  });
});

describe('Schlüsselwechsel', () => {
  it('übernimmt nextKeys in state/trusted-keys.json und vertraut ihnen danach', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ipamctl-keys-'));
    const file = path.join(dir, 'trusted-keys.json');
    try {
      const next = signingKey('2027-primary');
      expect(await readRotatedKeys(file)).toEqual([]);
      await persistNextKeys(file, [{ id: next.trusted.id, key: next.trusted.key }]);
      await persistNextKeys(file, [{ id: next.trusted.id, key: next.trusted.key }]);
      const keys = await loadTrustedKeys(file);
      expect(keys.filter((k) => k.key === next.trusted.key)).toHaveLength(1);
      const signed = signedManifest(manifestFor('1.3.0'), next);
      expect(
        verifyManifest({ manifestRaw: signed.raw, signature: signed.signature, keys, current, now })
          .ok,
      ).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('eingebettete Schlüsselliste ist gültig', () => {
    expect(Array.isArray(EMBEDDED_KEYS)).toBe(true);
  });
});
