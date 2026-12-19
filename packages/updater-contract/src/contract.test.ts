import { describe, expect, it } from 'vitest';
import {
  HMAC_HEADER_SIGNATURE,
  checkUpgrade,
  compareVersions,
  imageRefSchema,
  journalEventSchema,
  planUpgradePath,
  releaseManifestSchema,
  signRequest,
  verifyRequest,
} from './index';

const digest = (c: string) => `sha256:${c.repeat(64)}`;

const manifest = {
  schema: 1,
  version: '1.3.0',
  channel: 'stable',
  publishedAt: '2026-12-19T10:00:00.000Z',
  images: {
    app: `ghcr.io/getzorma/ipam-app@${digest('a')}`,
    updater: `ghcr.io/getzorma/ipam-updater@${digest('b')}`,
    proxy: `docker.io/library/caddy@${digest('c')}`,
    mariadb: `docker.io/library/mariadb@${digest('d')}`,
  },
  minUpgradeFrom: '1.2.0',
  minDockerVersion: '24.0',
  db: { schemaVersion: 3, reversible: true, contract: false },
  securityFix: false,
  changelog: '## 1.3.0',
};

describe('Versionen', () => {
  it('vergleicht inklusive Beta', () => {
    expect(compareVersions('1.2.0', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('1.3.0-beta.2', '1.3.0')).toBeLessThan(0);
    expect(compareVersions('1.3.0-beta.2', '1.3.0-beta.10')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
    expect(() => compareVersions('1.2', '1.2.0')).toThrow();
  });
});

describe('Release-Manifest', () => {
  it('akzeptiert ein gültiges Manifest', () => {
    expect(releaseManifestSchema.parse(manifest).version).toBe('1.3.0');
  });

  it('lehnt Tags, fremde Registries und unbekannte Felder ab', () => {
    expect(imageRefSchema.safeParse('ghcr.io/getzorma/ipam-app:1.3.0').success).toBe(false);
    expect(imageRefSchema.safeParse(`ghcr.io/evil/ipam-app@${digest('a')}`).success).toBe(false);
    expect(imageRefSchema.safeParse(`docker.io/library/nginx@${digest('a')}`).success).toBe(false);
    expect(releaseManifestSchema.safeParse({ ...manifest, command: 'rm -rf /' }).success).toBe(
      false,
    );
  });

  it('prüft Versionspfad und Kanal', () => {
    const stable = { version: '1.2.0', channel: 'stable' } as const;
    expect(checkUpgrade(stable, manifest as never)).toEqual({ ok: true });
    expect(checkUpgrade({ ...stable, version: '1.3.0' }, manifest as never)).toEqual({
      ok: false,
      reason: 'not_newer',
    });
    expect(checkUpgrade({ ...stable, version: '1.1.0' }, manifest as never)).toEqual({
      ok: false,
      reason: 'upgrade_path_violation',
    });
    expect(checkUpgrade(stable, { ...manifest, channel: 'beta' } as never)).toEqual({
      ok: false,
      reason: 'channel_mismatch',
    });
  });

  it('plant Zwischenversionen', () => {
    const releases = [
      { version: '1.3.0', minUpgradeFrom: '1.2.0' },
      { version: '1.4.0', minUpgradeFrom: '1.3.0' },
      { version: '1.5.0', minUpgradeFrom: '1.3.0' },
    ];
    expect(planUpgradePath('1.2.0', '1.5.0', releases)).toEqual(['1.3.0', '1.5.0']);
    expect(planUpgradePath('1.3.0', '1.5.0', releases)).toEqual(['1.5.0']);
    expect(planUpgradePath('1.1.0', '1.5.0', releases)).toBeNull();
  });
});

describe('HMAC', () => {
  const secret = 's3cret-'.repeat(8);
  const request = { method: 'POST', path: '/v1/updates', body: '{"a":1}' };
  const now = new Date('2026-12-19T10:00:00Z');

  it('akzeptiert eine korrekt signierte Anfrage', () => {
    const headers = signRequest(secret, request, { now });
    expect(verifyRequest(secret, request, headers, { now })).toMatchObject({ ok: true });
  });

  it('lehnt veränderten Body, falsches Secret und alte Zeitstempel ab', () => {
    const headers = signRequest(secret, request, { now });
    expect(verifyRequest(secret, { ...request, body: '{"a":2}' }, headers, { now })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
    expect(verifyRequest('x'.repeat(40), request, headers, { now })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
    expect(
      verifyRequest(secret, request, headers, { now: new Date(now.getTime() + 61_000) }),
    ).toEqual({ ok: false, reason: 'timestamp_skew' });
    expect(
      verifyRequest(secret, request, { ...headers, [HMAC_HEADER_SIGNATURE]: 'zz' }, { now }),
    ).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyRequest(secret, request, {}, { now })).toEqual({
      ok: false,
      reason: 'missing_headers',
    });
  });
});

describe('Job-Journal', () => {
  it('validiert Ereignisse', () => {
    const event = {
      seq: 1,
      ts: '2026-12-19T10:15:00.000Z',
      jobId: 'upd-20261219T101500Z-ab12cd',
      type: 'step.started',
      step: 'backup',
    };
    expect(journalEventSchema.parse(event)).toEqual(event);
    expect(journalEventSchema.safeParse({ ...event, step: 'rm' }).success).toBe(false);
  });
});
