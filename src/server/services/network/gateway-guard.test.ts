/**
 * Statischer Gateway-Schutztest (A §2.3, Ebene 1): Im gesamten Quelltext schreiben nur die dafür
 * vorgesehenen Dateien Gateway-Zeilen bzw. öffnen den Trigger-Kontext. Ergänzt die
 * dependency-cruiser-Regeln um eine Prüfung der Schreibzugriffe selbst.
 */
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../../..');
/** Kommentare entfernen – Erwähnungen in der Dokumentation sind keine Schreibzugriffe. */
const stripComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const sources = globSync('src/**/*.{ts,tsx}', { cwd: root })
  .map((file) => file.split(path.sep).join('/'))
  // Nur Servercode kann in die Datenbank schreiben; Komponenten und Seiten erreichen sie nur über
  // Services (dependency-cruiser). Tests und Mock-Daten in DTO-Form bleiben außen vor.
  .filter(
    (file) =>
      (file.startsWith('src/server/') || file.startsWith('src/app/')) &&
      !/\.test\.tsx?$/.test(file) &&
      !file.startsWith('src/server/mocks/') &&
      !/\/_mocks\//.test(file),
  )
  .map((file) => ({ file, text: stripComments(readFileSync(path.join(root, file), 'utf8')) }));

const filesMatching = (pattern: RegExp) =>
  sources
    .filter((s) => pattern.test(s.text))
    .map((s) => s.file)
    .sort();

describe('Gateway-Schreibzugriffe im Quelltext', () => {
  it('network_gateways schreiben nur Netz-Repo (anlegen/ändern/löschen) und Prefix-Repo (Netz löschen/aufteilen)', () => {
    expect(filesMatching(/\.(insert|update)\(\s*networkGateways\s*\)/)).toEqual([
      'src/server/repo/network-repo.ts',
    ]);
    expect(filesMatching(/\.delete\(\s*networkGateways\s*\)/)).toEqual([
      'src/server/repo/network-repo.ts',
      'src/server/repo/prefix-repo.ts',
    ]);
    // Roh-SQL auf die Tabelle: nur das Verschieben beim Aufteilen (Inhalt bleibt unverändert).
    expect(filesMatching(/UPDATE \$\{networkGateways\}/)).toEqual([
      'src/server/repo/prefix-repo.ts',
    ]);
  });

  it("status = 'gateway' setzt nur das eingefrorene Gateway-Adress-Repo", () => {
    expect(filesMatching(/status:\s*'gateway'/)).toEqual([
      'src/server/repo/gateway-address-repo.ts',
    ]);
  });

  it('den Trigger-Kontext öffnen nur Netz- und Prefix-Service', () => {
    expect(filesMatching(/withNetworkEditContext\(/)).toEqual([
      'src/server/services/network/create.ts',
      'src/server/services/network/index.ts',
      'src/server/services/prefix/index.ts',
    ]);
    expect(filesMatching(/@ipam_network_edit\s*=/)).toEqual([
      'src/server/db/network-edit-context.ts',
    ]);
  });

  it('die Gateway-Adressfunktionen ruft nur der Netz-Service', () => {
    expect(
      filesMatching(/\b(insertGatewayAddress|promoteToGateway|demoteGateway)\(/).filter(
        (file) => file !== 'src/server/repo/gateway-address-repo.ts',
      ),
    ).toEqual(['src/server/services/network/create.ts', 'src/server/services/network/index.ts']);
  });

  it('Seiten, Actions und Route Handler erreichen editNetwork/createNetwork nur über den Netz-Service', () => {
    const callers = filesMatching(/\bnetworkService\.(editNetwork|createNetwork)\(/);
    for (const file of callers) {
      expect(
        /^src\/app\/api\/v1\/networks\//.test(file) ||
          /^src\/app\/\(staff\)\/networks\/(\[id\]\/edit|new)\//.test(file) ||
          /^src\/server\/services\/(import|vpn)/.test(file) ||
          /^src\/server\/csv\//.test(file),
        `unerwarteter Aufrufer von „Netz bearbeiten“: ${file}`,
      ).toBe(true);
    }
  });
});
