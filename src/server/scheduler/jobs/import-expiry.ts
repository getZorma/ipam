import 'server-only';
import type { ScheduledJob } from '../types';

/** Nicht übernommene Import-Jobs ablaufen lassen und Nutzdaten leeren – Platzhalter aus AP-00, Besitzer: AP-16. */
export const importExpiryJob: ScheduledJob = {
  name: 'import-expiry',
  intervalSeconds: 3600,
  owner: 'AP-16',
  async run() {
    // not implemented: AP-16 (import-expiry)
  },
};
