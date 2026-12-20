import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { channelIndexSchema, releaseManifestSchema } from '@zorma-ipam/updater-contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publicKeyBase64 } from '../../../scripts/ci/release-lib';

/** Der ganze Weg wie im Workflow: manifest → sign → verify → index (als Kindprozess). */
describe('release.ts (CLI)', { timeout: 120_000 }, () => {
  const work = mkdtempSync(join(tmpdir(), 'release-cli-'));
  const DIGEST = `sha256:${'b'.repeat(64)}`;
  const { privateKey } = generateKeyPairSync('ed25519');
  const secret = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const root = process.cwd();

  const run = (args: string[], env: Record<string, string> = {}) =>
    execFileSync(
      join(root, 'node_modules/.bin/tsx'),
      [join(root, 'scripts/ci/release.ts'), ...args],
      {
        cwd: work,
        env: { ...process.env, ...env },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

  beforeAll(() => {
    mkdirSync(join(work, 'drizzle'));
    writeFileSync(join(work, 'drizzle/0000_init.sql'), 'CREATE TABLE a (id int);');
    writeFileSync(join(work, 'drizzle/0001_x.sql'), 'ALTER TABLE a ADD x int;');
    writeFileSync(
      join(work, 'CHANGELOG.md'),
      '# Changelog\n\n## [1.4.0] – 2026-12-19\n\n- [security] Fix\n- Neu\n\n## [1.3.0]\n\n- Alt\n',
    );
    writeFileSync(
      join(work, 'images.json'),
      JSON.stringify({
        app: `ghcr.io/getzorma/ipam-app@${DIGEST}`,
        updater: `ghcr.io/getzorma/ipam-updater@${DIGEST}`,
        proxy: `docker.io/library/caddy@${DIGEST}`,
        mariadb: `docker.io/library/mariadb@${DIGEST}`,
      }),
    );
    writeFileSync(
      join(work, 'keys.json'),
      JSON.stringify([{ id: 'test', key: publicKeyBase64(privateKey) }]),
    );
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it('erzeugt, signiert, prüft und indiziert ein Release', () => {
    run(['manifest', '--tag', 'v1.4.0', '--images', 'images.json', '--out', 'release.json']);
    const manifest = releaseManifestSchema.parse(
      JSON.parse(readFileSync(join(work, 'release.json'), 'utf8')),
    );
    expect(manifest).toMatchObject({
      version: '1.4.0',
      channel: 'stable',
      securityFix: true,
      db: { schemaVersion: 2, contract: false, reversible: true },
      changelog: '- [security] Fix\n- Neu',
    });

    run(['sign', '--manifest', 'release.json', '--out', 'release.json.sig'], {
      RELEASE_SIGNING_KEY: secret,
    });
    expect(readFileSync(join(work, 'release.json.sig'), 'utf8').trim()).toMatch(
      /^[A-Za-z0-9+/]{86}==$/,
    );
    expect(
      run([
        'verify',
        '--manifest',
        'release.json',
        '--signature',
        'release.json.sig',
        '--keys',
        'keys.json',
      ]),
    ).toContain('gültig');

    // manipuliertes Manifest ⇒ Exit-Code ≠ 0
    writeFileSync(
      join(work, 'tampered.json'),
      readFileSync(join(work, 'release.json'), 'utf8').replace('1.4.0', '1.4.1'),
    );
    expect(() =>
      run([
        'verify',
        '--manifest',
        'tampered.json',
        '--signature',
        'release.json.sig',
        '--keys',
        'keys.json',
      ]),
    ).toThrow();

    mkdirSync(join(work, 'channels'));
    run([
      'index',
      '--manifest',
      'release.json',
      '--base-url',
      'https://github.com/getZorma/ipam/releases',
      '--dir',
      'channels',
    ]);
    const stable = channelIndexSchema.parse(
      JSON.parse(readFileSync(join(work, 'channels/stable.json'), 'utf8')),
    );
    expect(stable.latest).toBe('1.4.0');
    expect(stable.releases[0]).toMatchObject({
      securityFix: true,
      manifestUrl: 'https://github.com/getZorma/ipam/releases/download/v1.4.0/release.json',
      signatureUrl: 'https://github.com/getZorma/ipam/releases/download/v1.4.0/release.json.sig',
    });
  });

  it('Signieren ohne Secret schlägt fehl', () => {
    expect(() =>
      run(['sign', '--manifest', 'release.json', '--out', 'x.sig'], { RELEASE_SIGNING_KEY: '' }),
    ).toThrow();
  });

  it('fehlender Changelog-Abschnitt bricht den Release ab', () => {
    expect(() =>
      run(['manifest', '--tag', 'v9.9.9', '--images', 'images.json', '--out', 'x.json']),
    ).toThrow();
  });
});
