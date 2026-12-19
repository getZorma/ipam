import 'server-only';
import type { ScheduledJob } from '../types';

/** Täglicher Update-Check (abschaltbar über UPDATE_CHECK_ENABLED) – Platzhalter aus AP-00, Besitzer: AP-B8. */
export const updateCheckJob: ScheduledJob = {
  name: 'update-check',
  intervalSeconds: 86400,
  owner: 'AP-B8',
  async run() {
    // not implemented: AP-B8 (update-check)
  },
};
