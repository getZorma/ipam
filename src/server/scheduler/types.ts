/**
 * Periodische Aufgaben (Plan B §3.9): kleiner In-App-Scheduler mit DB-Advisory-Lock, damit bei
 * mehreren Replikaten nur eine Instanz arbeitet. Den Läufer (`runner.ts`, Start in
 * `src/instrumentation.ts`) implementiert AP-B1; die Jobs gehören den genannten Paketen.
 */
export interface ScheduledJob {
  /** Eindeutig; Teil des Lock-Namens `ipam_job_<name>`. */
  name: string;
  /** Abstand zwischen zwei Läufen. */
  intervalSeconds: number;
  /** Arbeitspaket, das den Job implementiert. */
  owner: string;
  /** Muss idempotent sein; Fehler werden geloggt und beenden den Scheduler nicht. */
  run(): Promise<void>;
}
