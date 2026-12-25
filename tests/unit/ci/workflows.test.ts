import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Statische Prüfungen der Workflows (kein YAML-Parser nötig: die Dateien haben eine feste,
 * von prettier erzwungene Form). Sie sichern die sicherheitsrelevanten Zusagen ab:
 * Signaturschlüssel nur im geschützten Environment, minimale Rechte, keine unsicheren Trigger.
 */
const dir = '.github/workflows';
const files = readdirSync(dir).filter((f) => f.endsWith('.yml'));
const read = (name: string) => readFileSync(join(dir, name), 'utf8');

/** Jobs eines Workflows: Name → Textblock. */
function jobs(source: string): Map<string, string> {
  const start = source.search(/^jobs:\s*$/m);
  const body = source.slice(start).split('\n').slice(1);
  const result = new Map<string, string>();
  let current: string | null = null;
  for (const line of body) {
    const header = /^ {2}([a-z0-9_-]+):\s*$/.exec(line);
    if (header) {
      current = header[1] as string;
      result.set(current, '');
    } else if (current) result.set(current, `${result.get(current)}${line}\n`);
  }
  return result;
}

/** Inhalt aller `run:`-Blöcke (Einrückung größer als die der `run:`-Zeile). */
function runBlocks(source: string): string[] {
  const lines = source.split('\n');
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = /^(\s*)(?:- )?run:\s*(.*)$/.exec(lines[i] ?? '');
    if (!match) continue;
    const indent = (match[1] ?? '').length;
    const body = [match[2] ?? ''];
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j] ?? '';
      if (line.trim() !== '' && line.length - line.trimStart().length <= indent) break;
      body.push(line);
    }
    blocks.push(body.join('\n'));
  }
  return blocks;
}

describe('Workflows', () => {
  it('es gibt CI, Release, Promotion und Upgrade-Test', () => {
    expect(files.sort()).toEqual(['ci.yml', 'promote.yml', 'release.yml', 'upgrade-test.yml']);
  });

  it('der private Signaturschlüssel kommt nur im Release-Workflow und nur im geschützten Environment vor', () => {
    for (const file of files) {
      const source = read(file);
      const uses = [...jobs(source)].filter(([, block]) => block.includes('RELEASE_SIGNING_KEY'));
      if (file !== 'release.yml') {
        expect(uses, file).toEqual([]);
        continue;
      }
      expect(uses.map(([name]) => name)).toEqual(['manifest']);
      expect(uses[0]?.[1]).toMatch(/^\s{4}environment: release-signing$/m);
    }
  });

  it('der Schlüssel wird nie ausgegeben oder als Argument übergeben', () => {
    const source = read('release.yml');
    expect(source).not.toMatch(/echo[^\n]*RELEASE_SIGNING_KEY/);
    const stepLines = source
      .split('\n')
      .filter((l) => !l.trim().startsWith('#') && l.includes('RELEASE_SIGNING_KEY'));
    // nur die Zuweisung `RELEASE_SIGNING_KEY: ${{ secrets.… }}` im env-Block
    for (const line of stepLines) {
      expect(line.trim()).toBe('RELEASE_SIGNING_KEY: ${{ secrets.RELEASE_SIGNING_KEY }}');
    }
  });

  it('Standardrechte sind schreibgeschützt; Schreibrechte nur an Jobs, die sie brauchen', () => {
    for (const file of files) {
      const source = read(file);
      expect(source, file).toMatch(/^permissions:\n {2}contents: read$/m);
      const top = source.slice(0, source.search(/^jobs:/m));
      expect(top, file).not.toMatch(/write/);
    }
    const release = jobs(read('release.yml'));
    for (const [name, block] of release) {
      const writes = /packages: write|contents: write/.test(block);
      expect(writes, name).toBe(name === 'images' || name === 'publish');
    }
  });

  it('keine gefährlichen Trigger (pull_request_target) und keine unsicheren Aktionsreferenzen', () => {
    for (const file of files) {
      const source = read(file);
      expect(source, file).not.toContain('pull_request_target');
      for (const [, action, ref] of source.matchAll(/uses:\s+([\w./-]+)@(\S+)/g)) {
        expect(['main', 'master', 'latest'], `${file}: ${action}@${ref}`).not.toContain(ref);
      }
    }
  });

  it('Aktionen sind auf Commit-SHAs gepinnt – mit der Version als Kommentar', () => {
    const pinned = new Map<string, Set<string>>();
    let count = 0;
    for (const file of files) {
      for (const line of read(file).split('\n')) {
        const match = /^\s*(?:- )?uses:\s+(\S+)(.*)$/.exec(line);
        if (!match) continue;
        const [, reference, rest] = match as unknown as [string, string, string];
        // Eigene, wiederverwendbare Workflows liegen im selben Commit.
        if (reference.startsWith('./')) continue;
        count += 1;
        const [action, ref] = reference.split('@') as [string, string];
        expect(ref, `${file}: ${reference}`).toMatch(/^[0-9a-f]{40}$/);
        expect(rest, `${file}: ${reference} ohne Versionskommentar`).toMatch(/^ # v\d+\.\d+\.\d+$/);
        const repository = action.split('/').slice(0, 2).join('/');
        pinned.set(repository, (pinned.get(repository) ?? new Set()).add(`${ref}${rest}`));
      }
    }
    expect(count).toBeGreaterThan(30);
    // Jede Aktion überall in derselben Version – sonst driftet ein Workflow unbemerkt.
    for (const [repository, versions] of pinned) {
      expect([...versions], repository).toHaveLength(1);
    }
  });

  it('Eingaben fließen nie direkt in Shell-Skripte (Injection): nur über env', () => {
    for (const file of files) {
      const source = read(file);
      expect(runBlocks(source).length, file).toBeGreaterThan(0);
      for (const script of runBlocks(source)) {
        expect(script, file).not.toMatch(
          /\$\{\{\s*(github\.event\.(head_commit|pull_request|issue)|inputs\.)/,
        );
      }
    }
  });

  it('der Release baut nur bei Tags und nutzt vorher die vollständige CI', () => {
    const source = read('release.yml');
    expect(source).toMatch(/^ {4}tags: \['v\[0-9\]\+\.\[0-9\]\+\.\[0-9\]\+', /m);
    expect(source).not.toMatch(/branches:/);
    const all = jobs(source);
    expect(all.get('ci')).toContain('uses: ./.github/workflows/ci.yml');
    expect(all.get('images')).toMatch(/needs: \[ci, prepare, keys\]/);
    expect(all.get('images')).toContain('linux/amd64,linux/arm64');
    expect(all.get('manifest')).toMatch(/needs: \[prepare, images\]/);
    expect(all.get('publish')).toMatch(/needs: \[prepare, manifest\]/);
  });

  it('der Release bettet die öffentlichen Schlüssel vor dem Bauen ein und veröffentlicht setup.sh', () => {
    const all = jobs(read('release.yml'));
    const keys = all.get('keys') ?? '';
    expect(keys).toContain('RELEASE_PUBLIC_KEYS: ${{ vars.RELEASE_PUBLIC_KEYS }}');
    expect(keys).toContain('run: scripts/ci/embed-release-keys.sh');
    expect(keys).toContain('updater/keys/trusted-keys.json');
    expect(keys).toContain('setup.sh');
    // Der Job mit den Schlüsseln kennt weder das Signatur-Secret noch Schreibrechte.
    expect(keys).not.toMatch(/secrets\.|environment:|write/);

    // Images: Artefakt laden, prüfen, erst dann bauen.
    const images = all.get('images') ?? '';
    const download = images.indexOf('name: release-keys');
    const build = images.indexOf('docker/build-push-action@');
    expect(download).toBeGreaterThan(0);
    expect(build).toBeGreaterThan(download);
    expect(images).toContain('PLACEHOLDER-');

    // ipamctl verify-manifest läuft mit denselben eingebetteten Schlüsseln.
    const manifest = all.get('manifest') ?? '';
    expect(manifest.indexOf('name: release-keys')).toBeGreaterThan(0);
    expect(manifest.indexOf('name: release-keys')).toBeLessThan(
      manifest.indexOf('ipamctl.mjs verify-manifest'),
    );

    // setup.sh (mit Schlüsseln) und Prüfsumme sind Release-Assets.
    const publish = all.get('publish') ?? '';
    expect(publish).toMatch(/gh release create [^\n]*\\\n\s+setup\.sh setup\.sh\.sha256/);
    expect(publish).toContain('sha256sum --check setup.sh.sha256');

    // Das Skript selbst ruft deploy/embed-keys.sh auf.
    const script = readFileSync('scripts/ci/embed-release-keys.sh', 'utf8');
    expect(script).toContain('deploy/embed-keys.sh');
    expect(script).toContain('RELEASE_PUBLIC_KEYS');
  });

  it('die Promotion verlangt Freigabe über ein eigenes Environment', () => {
    const all = jobs(read('promote.yml'));
    expect(all.get('promote')).toMatch(/^\s{4}environment: release-promotion$/m);
  });

  it('CI: alle Prüfungen hängen am Gate `ci-ok`', () => {
    const source = read('ci.yml');
    const all = jobs(source);
    const gate = all.get('ci-ok') ?? '';
    const needs =
      /needs:\s*\[([^\]]+)\]/
        .exec(gate)?.[1]
        ?.split(',')
        .map((s) => s.trim())
        .filter(Boolean) ?? [];
    expect(needs.sort()).toEqual([...all.keys()].filter((name) => name !== 'ci-ok').sort());
    for (const required of [
      'migrations',
      'integration',
      'security',
      'e2e',
      'shell',
      'deploy',
      'hadolint',
      'audit',
      'trivy',
      'secret-scan',
      'codeql',
    ]) {
      expect(all.has(required), required).toBe(true);
    }
    expect(source).toContain('workflow_call:');
  });

  it('CI: Sicherheits-Suite, E2E gegen den Produktions-Build, shellcheck, Bereitstellungsdateien', () => {
    const all = jobs(read('ci.yml'));
    expect(all.get('security')).toContain('run: pnpm test:security');
    expect(all.get('security')).toContain('image: mariadb:11.8');

    const e2e = all.get('e2e') ?? '';
    expect(e2e).toContain('image: mariadb:11.8');
    expect(e2e).toContain('image: axllent/mailpit:');
    expect(e2e).toContain('E2E_SERVER: start');
    expect(e2e).toContain('E2E_DATABASE_ADMIN_URL:');
    expect(e2e.indexOf('run: pnpm build')).toBeLessThan(e2e.indexOf('run: pnpm test:e2e'));
    // Echte Daten, echter Login: weder Dev-Attrappe noch UI-Mocks.
    expect(e2e).not.toMatch(/IPAM_DEV_AUTH|IPAM_UI_MOCKS/);

    const shell = all.get('shell') ?? '';
    for (const file of [
      'setup.sh',
      'deploy/validate.sh',
      'deploy/embed-keys.sh',
      'deploy/e2e/dind.sh',
    ]) {
      expect(shell, file).toContain(file);
    }
    expect(shell).toContain("'deploy/**/*.sh'");
    expect(shell).toContain('pnpm exec bats tests/setup-sh');

    const deploy = all.get('deploy') ?? '';
    expect(deploy).toContain('bash deploy/validate.sh');
    expect(deploy).toContain('scripts/ci/embed-release-keys.sh');
  });

  it('der Stack-Test im dind läuft nachts und auf Abruf – nicht in der PR-Pipeline', () => {
    const source = read('upgrade-test.yml');
    expect(source).toMatch(/^ {2}schedule:\n {4}- cron: /m);
    expect(source).toContain('workflow_dispatch:');
    expect(source).not.toMatch(/^ {2}(pull_request|push):/m);
    const all = jobs(source);
    const dind = all.get('dind') ?? '';
    expect(dind).toContain('run: bash deploy/e2e/dind.sh');
    expect(dind).toContain('PREVIOUS_REF: ${{ steps.previous.outputs.ref }}');
    // Der dind-Weg braucht keine veröffentlichten Releases und keinen Swarm auf dem Runner.
    expect(dind).not.toContain('docker swarm init');
    expect(dind).not.toContain('UPGRADE_TEST_ENABLED');
    expect(all.get('published')).toContain("vars.UPGRADE_TEST_ENABLED == 'true'");
    expect(read('ci.yml')).not.toContain('dind.sh\n');

    const script = readFileSync('deploy/e2e/dind.sh', 'utf8');
    expect(script).toContain('PREVIOUS_REF');
    expect(script).toContain('git -C "$ROOT" archive');
  });

  it('Integrationstests laufen gegen MariaDB 10.11 und 11.8', () => {
    expect(jobs(read('ci.yml')).get('integration')).toContain("mariadb: ['10.11', '11.8']");
  });
});
