/**
 * Globales Setup der Integrationstests: genau eine MariaDB für den gesamten Lauf.
 *
 * - Mit `TEST_DATABASE_URL` (Benutzer mit CREATE/DROP DATABASE, z. B. root) wird eine
 *   vorhandene Instanz verwendet – so läuft es in CI (Service-Container) und lokal gegen
 *   `deploy/compose.dev.yml`:
 *     TEST_DATABASE_URL=mysql://root:root@127.0.0.1:3307/ pnpm test:integration
 * - Ohne die Variable startet Testcontainers eine MariaDB (`TEST_MARIADB_IMAGE`, Standard 11.8).
 *
 * Jede Testdatei legt darin ihre eigene Datenbank an (tests/setup/integration.ts).
 */
import { MariaDbContainer, type StartedMariaDbContainer } from '@testcontainers/mariadb';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    /** mysql://root:…@host:port/ – ohne Datenbanknamen. */
    dbAdminUrl: string;
  }
}

let container: StartedMariaDbContainer | undefined;

export default async function setup(project: TestProject) {
  const external = process.env.TEST_DATABASE_URL;
  if (external) {
    const url = new URL(external);
    url.pathname = '/';
    project.provide('dbAdminUrl', url.toString());
    return;
  }

  container = await new MariaDbContainer(process.env.TEST_MARIADB_IMAGE ?? 'mariadb:11.8')
    .withRootPassword('root')
    .withCommand([
      '--character-set-server=utf8mb4',
      '--collation-server=utf8mb4_unicode_ci',
      '--default-time-zone=+00:00',
      '--innodb-lock-wait-timeout=10',
      '--max-connections=500',
      // Tests brauchen keine Dauerhaftigkeit – deutlich schneller.
      '--innodb-flush-log-at-trx-commit=0',
      '--sync-binlog=0',
    ])
    .withTmpFs({ '/var/lib/mysql': 'rw' })
    .start();

  project.provide(
    'dbAdminUrl',
    `mysql://root:root@${container.getHost()}:${container.getMappedPort(3306)}/`,
  );

  return async () => {
    await container?.stop();
  };
}
