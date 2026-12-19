import 'server-only';
import type { ScheduledJob } from '../types';

/** Audit-Einträge älter als AUDIT_RETENTION_DAYS löschen (eigener DB-Kontext @ipam_audit_purge) – Platzhalter aus AP-00, Besitzer: AP-03. */
export const auditRetentionJob: ScheduledJob = {
  name: 'audit-retention',
  intervalSeconds: 86400,
  owner: 'AP-03',
  async run() {
    // not implemented: AP-03 (audit-retention)
  },
};
