import 'server-only';
import type { ScheduledJob } from '../types';

/**
 * Aufbewahrung des Audit-Logs – bewusst ein No-op in der App (Koordinator-Entscheidung 4,
 * docs/ARBEITSPAKETE.md §5.1).
 *
 * Der App-DB-Benutzer `ipam_app` hat auf `audit_log` nur `SELECT, INSERT`; Trigger lehnen
 * UPDATE/DELETE ab, solange `@ipam_audit_purge` nicht gesetzt ist. Den Löschlauf führt daher
 * `ipamctl audit-purge` (AP-B6) mit dem Migrationsbenutzer aus – vom `backup`-Dienst nach
 * Zeitplan aufgerufen, Aufbewahrung `AUDIT_RETENTION_DAYS` (0 = unbegrenzt).
 *
 * Der Job bleibt registriert, damit der Scheduler-Vertrag stabil ist; er schreibt nichts.
 */
export const auditRetentionJob: ScheduledJob = {
  name: 'audit-retention',
  intervalSeconds: 86400,
  owner: 'AP-03',
  async run() {
    // Absichtlich leer: Löschen übernimmt `ipamctl audit-purge` (AP-B6).
  },
};
