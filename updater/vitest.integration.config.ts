/**
 * Integrationstests des Updaters gegen eine echte MariaDB (Wartungsmodus, Schema-Meta,
 * Audit-Löschlauf mit Trigger). Standard: geteilte Dev-Datenbank aus deploy/compose.dev.yml.
 *
 *   TEST_DATABASE_URL=mysql://root:root@127.0.0.1:3307/ pnpm --filter @zorma-ipam/updater test:integration
 */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'updater-integration',
    environment: 'node',
    include: ['test/integration/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
