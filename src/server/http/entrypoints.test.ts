/**
 * Statischer Test (AP-02, Plan A §2.4 / Plan B §1.5): Jede `route.ts` und jede
 * `'use server'`-Datei exportiert ausschließlich Wrapper-Ergebnisse – Ausnahme:
 * Route-Segment-Konfiguration.
 *
 * Zwei unabhängige Prüfungen:
 *   1. Quelltext: die ESLint-Regeln aus `eslint-plugin-ipam.mjs` laufen über alle Dateien
 *      (damit greifen sie in `pnpm test`, auch bevor sie in `eslint.config.mjs` stehen).
 *   2. Laufzeit: Jeder Export der geladenen Module trägt das Wrapper-Kennzeichen
 *      (`wrapperKind()`), und die Vorprüfungen (`wrapperMeta()`) passen zur Routentabelle.
 */
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Linter } from 'eslint';
import nextTs from 'eslint-config-next/typescript';
import { describe, expect, it } from 'vitest';
import { API_ROUTES, type ApiRouteDef } from '../contracts/api-routes';
import plugin from './eslint-plugin-ipam.mjs';
import { type PermissionSpec, wrapperKind, wrapperMeta } from './wrappers';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const srcRoot = path.join(repoRoot, 'src');

const SEGMENT_CONFIG = new Set([
  'dynamic',
  'dynamicParams',
  'revalidate',
  'fetchCache',
  'runtime',
  'preferredRegion',
  'maxDuration',
]);

const sourceFiles = globSync('**/*.{ts,tsx}', { cwd: srcRoot })
  .filter((file) => !/\.test\.tsx?$/.test(file) && !file.endsWith('.d.ts'))
  .map((file) => ({
    file: file.split(path.sep).join('/'),
    absolute: path.join(srcRoot, file),
    source: readFileSync(path.join(srcRoot, file), 'utf8'),
  }));

/** Beginnt die Datei (nach Kommentaren) mit der Direktive `'use server'`? */
function isUseServerFile(source: string): boolean {
  const withoutComments = source.replace(/^(?:\s+|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, '');
  return /^(['"])use server\1/.test(withoutComments);
}

const routeFiles = sourceFiles.filter((f) => /^app\/(?:.*\/)?route\.tsx?$/.test(f.file));
const actionFiles = sourceFiles.filter((f) => isUseServerFile(f.source));

const parser = nextTs.find((config) => config.languageOptions?.parser)?.languageOptions?.parser;
const linter = new Linter({ configType: 'flat' });

function lint(file: { absolute: string; source: string }) {
  return linter.verify(
    file.source,
    [
      {
        files: ['**/*.ts', '**/*.tsx'],
        languageOptions: {
          parser,
          ecmaVersion: 'latest',
          sourceType: 'module',
          parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: { ipam: plugin },
        rules: {
          'ipam/wrapped-entrypoints': 'error',
          'ipam/no-inline-server-actions': 'error',
        },
      },
    ],
    { filename: file.absolute },
  );
}

describe('Quelltext: ESLint-Regeln über alle Einstiegspunkte', () => {
  it('findet Einstiegspunkte', () => {
    expect(parser, 'TypeScript-Parser').toBeTruthy();
    expect(routeFiles.length).toBeGreaterThan(50);
    expect(actionFiles.length).toBeGreaterThan(0);
  });

  it.each(routeFiles.map((f) => [f.file, f] as const))('%s', (_name, file) => {
    expect(lint(file).map((m) => `${m.line}: ${m.message}`)).toEqual([]);
  });

  it.each(actionFiles.map((f) => [f.file, f] as const))("'use server': %s", (_name, file) => {
    expect(lint(file).map((m) => `${m.line}: ${m.message}`)).toEqual([]);
  });

  it('kein „use server“ in Funktionsrümpfen (Inline-Actions) – im gesamten Quelltext', () => {
    const offenders = sourceFiles
      .filter((f) => /['"]use server['"]/.test(f.source))
      .flatMap((f) =>
        lint(f)
          .filter((m) => m.ruleId === 'ipam/no-inline-server-actions' || m.fatal)
          .map((m) => `${f.file}:${m.line} ${m.message}`),
      );
    expect(offenders).toEqual([]);
  });
});

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

const normalize = (permission: PermissionSpec | 'public'): string =>
  permission === null || permission === 'public'
    ? String(permission)
    : (typeof permission === 'string' ? [permission] : [...permission]).sort().join('|');

describe('Laufzeit: Exporte tragen das Wrapper-Kennzeichen', () => {
  it.each(routeFiles.map((f) => [f.file, f] as const))('%s', async (name, file) => {
    const loaded = (await import(/* @vite-ignore */ file.absolute)) as Record<string, unknown>;
    const routePath = `/${path.posix.dirname(name).replace(/^app\/api\/?/, '')}`;
    const exported = Object.keys(loaded).filter((key) => !SEGMENT_CONFIG.has(key));
    expect(exported.length, 'mindestens ein Handler').toBeGreaterThan(0);

    for (const key of exported) {
      expect(METHODS as readonly string[], `${name}: Export ${key}`).toContain(key);
      const kind = wrapperKind(loaded[key]);
      expect(
        kind === 'api' || kind === 'public-api',
        `${name}: ${key} ist kein Wrapper-Ergebnis`,
      ).toBe(true);

      // Abgleich mit der Routentabelle: öffentlich ⇔ publicApi; gleiches Recht der Grobprüfung.
      const declared = API_ROUTES.find(
        (route: ApiRouteDef) => route.method === key && route.path === routePath,
      );
      expect(declared, `${key} ${routePath} fehlt in API_ROUTES`).toBeDefined();
      const meta = wrapperMeta(loaded[key])!;
      expect(meta.kind === 'public-api', `${key} ${routePath}: öffentlich?`).toBe(
        declared!.permission === 'public',
      );
      if (declared!.permission !== 'public') {
        expect(normalize(meta.permission), `${key} ${routePath}: Recht`).toBe(
          normalize(declared!.permission),
        );
      }
      // Zielgruppe und Token-Sperre prüft tests/integration/authz/routes-matrix.test.ts am
      // Verhalten (Route × Rolle).
    }
  });

  it.each(actionFiles.map((f) => [f.file, f] as const))("'use server': %s", async (name, file) => {
    const loaded = (await import(/* @vite-ignore */ file.absolute)) as Record<string, unknown>;
    const exported = Object.keys(loaded);
    expect(exported.length, 'mindestens eine Action').toBeGreaterThan(0);
    for (const key of exported) {
      const kind = wrapperKind(loaded[key]);
      expect(
        kind === 'action' || kind === 'public-action',
        `${name}: ${key} ist kein Ergebnis von authedAction/publicAction`,
      ).toBe(true);
    }
  });
});

describe('Kennzeichen', () => {
  it('wrapperKind/wrapperMeta erkennen nur Wrapper-Ergebnisse', () => {
    expect(wrapperKind(async () => new Response())).toBeNull();
    expect(wrapperKind(undefined)).toBeNull();
    expect(wrapperMeta({})).toBeNull();
  });
});
