/**
 * Vor jedem Lauf: Datenbank auf den Schemastand bringen, leeren und neu befüllen. Der Server
 * läuft zu diesem Zeitpunkt bereits (Playwright startet `webServer` vor `globalSetup`).
 */
import { ensureDatabase } from './db';
import { clearMailbox } from './mailpit';
import { seed } from './seed';

export default async function globalSetup(): Promise<void> {
  await ensureDatabase();
  await seed();
  await clearMailbox();
}
