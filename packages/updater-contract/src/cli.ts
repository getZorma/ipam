/**
 * `ipamctl` – CLI-Vertrag in maschinenlesbarer Form. Die ausführliche Beschreibung steht in
 * `docs/contracts/ipamctl.md`; `setup.sh` (B7) und der Updater-Service (B6) halten sich daran.
 */
export const IPAMCTL_COMMANDS = [
  'install',
  'update',
  'rollback',
  'backup',
  'restore',
  'status',
  'verify-manifest',
  'serve',
  'backup-scheduler',
  'job-run',
  'version',
  /** Audit-Löschlauf (Koordinator-Entscheidung 5.1/4), vom `backup`-Dienst nach Zeitplan. */
  'audit-purge',
] as const;
export type IpamctlCommand = (typeof IPAMCTL_COMMANDS)[number];

export const IPAMCTL_EXIT = {
  OK: 0,
  /** Unerwarteter Fehler. */
  ERROR: 1,
  /** Falscher Aufruf oder fehlerhafte Konfiguration – nichts verändert. */
  USAGE: 2,
  /** Preflight fehlgeschlagen (Docker, Plattenplatz, DB …) – nichts verändert. */
  PREFLIGHT_FAILED: 3,
  /** Manifest abgelehnt (Signatur, Kanal, Versionspfad, Registry) – nichts verändert. */
  MANIFEST_REJECTED: 4,
  /** Ein anderer Job läuft – nichts verändert. */
  BUSY: 5,
  /** Job fehlgeschlagen, automatisches Rollback erfolgreich – System läuft auf der Vorversion. */
  FAILED_ROLLED_BACK: 6,
  /** Job fehlgeschlagen und Rollback fehlgeschlagen – manuelles Eingreifen nötig. */
  FAILED_UNRECOVERED: 7,
  /** Nichts zu tun (z. B. bereits aktuell). */
  NOOP: 8,
} as const;
export type IpamctlExitCode = (typeof IPAMCTL_EXIT)[keyof typeof IPAMCTL_EXIT];

/** Umgebungsvariablen, die `ipamctl` auswertet (zusätzlich zu `config/ipam.env`). */
export const IPAMCTL_ENV = {
  home: 'IPAM_HOME',
  channel: 'UPDATE_CHANNEL',
  manifestBaseUrl: 'UPDATE_MANIFEST_BASE_URL',
  updaterTokenFile: 'UPDATER_TOKEN_FILE',
  dbRootPasswordFile: 'DB_ROOT_PASSWORD_FILE',
  dbMigratePasswordFile: 'DB_MIGRATE_PASSWORD_FILE',
  backupRetentionDaily: 'BACKUP_RETENTION_DAILY',
  backupRetentionWeekly: 'BACKUP_RETENTION_WEEKLY',
  backupCron: 'BACKUP_CRON',
  backupAgeRecipients: 'BACKUP_AGE_RECIPIENTS',
  auditRetentionDays: 'AUDIT_RETENTION_DAYS',
} as const;

/** Name des einmaligen Swarm-Jobs je Lauf: `ipam-job-<jobId>`. */
export const JOB_SERVICE_PREFIX = 'ipam-job-';
