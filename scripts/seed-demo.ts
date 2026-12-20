/**
 * Zorma IPAM – Demodaten (`pnpm db:seed:demo`). Inhalt und Zugangsdaten: docs/DEMO.md.
 *
 * Idempotent; setzt ein migriertes Schema voraus (`pnpm db:migrate`). Die Daten entstehen über
 * die Services (scripts/lib/demo-seed.ts) – deshalb läuft das Skript mit `tsx` gegen die
 * Quellen und ist kein Teil des Produktions-Images.
 *
 * Nur für Entwicklung, Tests und Vorführungen: Mit `NODE_ENV=production` bricht das Skript ab,
 * solange nicht `IPAM_ALLOW_DEMO_SEED=1` gesetzt ist – die Passwörter sind öffentlich bekannt.
 * `DEMO_PASSWORD` überschreibt das gemeinsame Passwort der Demo-Konten.
 */
import { closeDb } from '@/server/db/client';
import { seedDemo } from './lib/demo-seed';

let exitCode = 0;
try {
  if (process.env.NODE_ENV === 'production' && process.env.IPAM_ALLOW_DEMO_SEED !== '1') {
    throw new Error(
      'Demodaten enthalten öffentlich bekannte Passwörter und sind nicht für die Produktion ' +
        'gedacht (zum Erzwingen: IPAM_ALLOW_DEMO_SEED=1).',
    );
  }
  const created = await seedDemo({
    password: process.env.DEMO_PASSWORD,
    log: (message) => console.error(`[seed:demo] ${message}`),
  });
  console.error(
    created === 0
      ? '[seed:demo] Demodaten bereits vollständig – nichts geändert.'
      : `[seed:demo] ${created} Objekte angelegt. Zugangsdaten: docs/DEMO.md`,
  );
} catch (error) {
  exitCode = 1;
  console.error(`[seed:demo] FEHLER: ${error instanceof Error ? error.message : String(error)}`);
  const details = (error as { details?: unknown } | null)?.details;
  if (details) console.error(JSON.stringify(details, null, 2));
} finally {
  await closeDb().catch(() => {});
}
process.exit(exitCode);
