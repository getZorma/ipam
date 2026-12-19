/**
 * Hält Routentabelle (`src/server/contracts/api-routes.ts`) und `route.ts`-Dateien synchron:
 * Ein Endpunkt ohne Tabelleneintrag – oder umgekehrt – lässt den Test fehlschlagen.
 */
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isPermission } from '@/server/authz/permissions';
import { API_ROUTES } from '@/server/contracts/api-routes';

const apiRoot = path.resolve(import.meta.dirname, '../../src/app/api');
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

const files = globSync('**/route.ts', { cwd: apiRoot }).map((file) => ({
  route: `/${path.dirname(file).split(path.sep).join('/')}`,
  source: readFileSync(path.join(apiRoot, file), 'utf8'),
}));

const exported = files.flatMap(({ route, source }) =>
  METHODS.filter((m) =>
    new RegExp(`export\\s+(const|async function|function)\\s+${m}\\b`).test(source),
  ).map((method) => `${method} ${route}`),
);
const declared = API_ROUTES.map((r) => `${r.method} ${r.path}`);

describe('Routentabelle', () => {
  it('enthält jeden implementierten Endpunkt', () => {
    expect(exported.filter((e) => !declared.includes(e))).toEqual([]);
  });

  it('nennt keinen Endpunkt, für den die route.ts fehlt', () => {
    expect(declared.filter((d) => !exported.includes(d))).toEqual([]);
  });

  it('ist eindeutig und verwendet nur bekannte Rechte', () => {
    expect(new Set(declared).size).toBe(declared.length);
    for (const route of API_ROUTES) {
      if (route.permission === null || route.permission === 'public') continue;
      const list = typeof route.permission === 'string' ? [route.permission] : route.permission;
      for (const permission of list) expect(isPermission(permission), permission).toBe(true);
    }
  });

  it('benennt dynamische Segmente einheitlich [id]', () => {
    for (const route of API_ROUTES) {
      for (const segment of route.path.match(/\[[^\]]+\]/g) ?? []) expect(segment).toBe('[id]');
    }
  });

  it('exportiert in route.ts nur Wrapper-Ergebnisse (statisch geprüft)', () => {
    const wrappers =
      /=\s*(withApi|publicApi|notImplementedRoute|notImplementedPublicRoute)\s*(<[^>]*>)?\(/;
    for (const { route, source } of files) {
      for (const line of source.split('\n')) {
        const match = /^export\s+const\s+(\w+)\b/.exec(line);
        if (!match) continue;
        if (['dynamic', 'runtime', 'maxDuration', 'revalidate', 'fetchCache'].includes(match[1]!))
          continue;
        expect(wrappers.test(line), `${route}: ${line.trim()}`).toBe(true);
      }
      expect(
        /^export\s+(async\s+)?function\s/m.test(source),
        `${route}: nackte Funktion exportiert`,
      ).toBe(false);
    }
  });
});
