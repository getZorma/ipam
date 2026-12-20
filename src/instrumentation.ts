/**
 * Start-Hook des Servers (Next.js `instrumentation.ts`) – Besitzer AP-B1.
 *
 * Startet den In-App-Scheduler (Session-/Rate-Limit-Aufräumen, Update-Check …) genau einmal je
 * Server-Instanz. Nur in der Node-Laufzeit, nicht während `next build` und nicht in Tests.
 * Migrationen laufen hier bewusst nicht: In Produktion migriert ausschließlich der Updater-Job
 * (Gesamtplan §3).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  if (process.env.NODE_ENV === 'test' || process.env.IPAM_SCHEDULER === 'off') return;

  const { startScheduler } = await import('@/server/scheduler/runner');
  startScheduler();
}
