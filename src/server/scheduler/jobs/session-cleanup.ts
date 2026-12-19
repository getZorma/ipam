import 'server-only';
import type { ScheduledJob } from '../types';

/** Abgelaufene Sessions und Einmal-Tokens löschen – Platzhalter aus AP-00, Besitzer: AP-B1. */
export const sessionCleanupJob: ScheduledJob = {
  name: 'session-cleanup',
  intervalSeconds: 900,
  owner: 'AP-B1',
  async run() {
    // not implemented: AP-B1 (session-cleanup)
  },
};
