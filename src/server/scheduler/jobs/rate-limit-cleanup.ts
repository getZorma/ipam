import 'server-only';
import type { ScheduledJob } from '../types';

/** Abgelaufene Rate-Limit-Buckets löschen – Platzhalter aus AP-00, Besitzer: AP-B1. */
export const rateLimitCleanupJob: ScheduledJob = {
  name: 'rate-limit-cleanup',
  intervalSeconds: 3600,
  owner: 'AP-B1',
  async run() {
    // not implemented: AP-B1 (rate-limit-cleanup)
  },
};
