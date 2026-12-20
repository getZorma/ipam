import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const root = import.meta.dirname;

const alias = {
  '@': path.join(root, 'src'),
  '@tests': path.join(root, 'tests'),
  // `server-only` wirft außerhalb des React-Server-Bundles – in Tests durch ein leeres Modul ersetzt.
  'server-only': path.join(root, 'tests/setup/server-only.ts'),
};

/**
 * Vier Projekte:
 *   unit         reine Logik (Node), liegt bei den Dateien:   src/**\/*.test.ts, packages, updater
 *   ui           Komponenten (jsdom):                         src/**\/*.test.tsx
 *   integration  gegen echte MariaDB (Testcontainers):        tests/integration/**\/*.test.ts
 *   security     Sicherheits-Suite gegen echte MariaDB:       tests/security/**\/*.test.ts
 *
 * `pnpm test` = unit + ui (ohne Docker). `pnpm test:integration` und `pnpm test:security`
 * brauchen Docker oder eine vorhandene Datenbank über TEST_DATABASE_URL.
 */
export default defineConfig({
  resolve: { alias },
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**', 'packages/**/src/**', 'updater/src/**'],
      exclude: ['src/components/ui/**', '**/*.test.*'],
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          setupFiles: ['tests/setup/env.ts'],
          include: [
            'src/**/*.test.ts',
            'tests/unit/**/*.test.ts',
            'packages/**/src/**/*.test.ts',
            'updater/src/**/*.test.ts',
          ],
          // Großzügig wegen Property-Tests und paralleler Last (mehrere Worktrees auf einem Rechner).
          testTimeout: 15_000,
        },
      },
      {
        extends: true,
        plugins: [react()],
        test: {
          name: 'ui',
          environment: 'jsdom',
          include: ['src/**/*.test.tsx', 'tests/unit/**/*.test.tsx'],
          setupFiles: ['tests/setup/env.ts', 'tests/setup/ui.ts'],
          testTimeout: 15_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          environment: 'node',
          include: ['tests/integration/**/*.test.ts'],
          globalSetup: ['tests/setup/integration.global.ts'],
          setupFiles: ['tests/setup/env.ts', 'tests/setup/integration.ts'],
          testTimeout: 30_000,
          hookTimeout: 120_000,
          // Jede Testdatei bekommt eine eigene Datenbank (A §5.1); Dateien laufen parallel.
          pool: 'forks',
        },
      },
      {
        // Sicherheits-Suite (AP-17/AP-B9): echte Sessions und Tokens gegen die Route Handler und
        // Server Actions, Mandantentrennung, Gateway-Schutz, statische Prüfungen des Stacks.
        extends: true,
        test: {
          name: 'security',
          environment: 'node',
          include: ['tests/security/**/*.test.ts'],
          globalSetup: ['tests/setup/integration.global.ts'],
          setupFiles: ['tests/setup/env.ts', 'tests/setup/integration.ts'],
          testTimeout: 60_000,
          hookTimeout: 180_000,
          pool: 'forks',
        },
      },
    ],
  },
});
