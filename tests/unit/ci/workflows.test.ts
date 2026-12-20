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
    expect(all.get('images')).toMatch(/needs: \[ci, prepare\]/);
    expect(all.get('images')).toContain('linux/amd64,linux/arm64');
    expect(all.get('manifest')).toMatch(/needs: \[prepare, images\]/);
    expect(all.get('publish')).toMatch(/needs: \[prepare, manifest\]/);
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
      /needs: \[(.+)\]/
        .exec(gate)?.[1]
        ?.split(',')
        .map((s) => s.trim()) ?? [];
    expect(needs.sort()).toEqual([...all.keys()].filter((name) => name !== 'ci-ok').sort());
    for (const required of [
      'migrations',
      'integration',
      'e2e',
      'shell',
      'hadolint',
      'audit',
      'secret-scan',
      'codeql',
    ]) {
      expect(all.has(required), required).toBe(true);
    }
    expect(source).toContain('workflow_call:');
  });

  it('Integrationstests laufen gegen MariaDB 10.11 und 11.8', () => {
    expect(jobs(read('ci.yml')).get('integration')).toContain("mariadb: ['10.11', '11.8']");
  });
});
