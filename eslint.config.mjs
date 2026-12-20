import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';
import prettier from 'eslint-config-prettier/flat';
import ipam from './src/server/http/eslint-plugin-ipam.mjs';

/**
 * Architekturregeln, die sich pro Datei prüfen lassen, stehen hier; alles, was den
 * Abhängigkeitsgraphen betrifft, prüft dependency-cruiser (.dependency-cruiser.cjs).
 */
export default defineConfig([
  ...nextVitals,
  ...nextTs,
  prettier,
  globalIgnores([
    '.next/**',
    'out/**',
    'build/**',
    'dist/**',
    '**/dist/**',
    'coverage/**',
    'playwright-report/**',
    'test-results/**',
    'next-env.d.ts',
    'drizzle/**',
    // shadcn/ui-Quelltext wird unverändert übernommen (Updates per CLI).
    'src/components/ui/**',
    'src/hooks/use-mobile.ts',
  ]),
  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      'no-console': ['warn', { allow: ['warn', 'error', 'info'] }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },
  {
    // DB-Zugriff nur im Repo-Layer (zusätzlich per dependency-cruiser abgesichert).
    files: ['src/app/**', 'src/components/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/server/db', '@/server/db/*', '@/server/repo', '@/server/repo/*'],
              message:
                'Seiten und Komponenten greifen nie direkt auf DB oder Repos zu – nur über Services (A §2.4).',
            },
          ],
        },
      ],
    },
  },
  {
    // Reine IP-Mathematik: läuft in Browser und Server, keine Node-/Server-Abhängigkeiten.
    files: ['src/lib/ip/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [{ group: ['@/server/*', 'node:*', 'next', 'next/*', 'react', 'server-only'] }],
        },
      ],
    },
  },
  // Einstiegspunkte nur über die Wrapper (AGENTS.md Regel 4).
  { files: ['src/**/*.{ts,tsx}'], plugins: { ipam }, rules: ipam.configs.recommended.rules },
  {
    files: ['scripts/**', 'updater/**', 'tests/**', '**/*.test.ts', '**/*.test.tsx'],
    rules: { 'no-console': 'off' },
  },
]);
