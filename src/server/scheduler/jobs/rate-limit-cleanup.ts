import 'server-only';
import { rateLimiter } from '../../auth/rate-limiter';
import { logger } from '../../log';
import type { ScheduledJob } from '../types';

/**
 * Abgelaufene Rate-Limit-Buckets löschen – Besitzer: AP-B1.
 * Abgelaufene Zähler und Sperren zählen ohnehin nicht mehr; der Job hält nur die Tabelle klein.
 */
export const rateLimitCleanupJob: ScheduledJob = {
  name: 'rate-limit-cleanup',
  intervalSeconds: 3600,
  owner: 'AP-B1',
  async run() {
    const buckets = await rateLimiter.purgeExpired();
    if (buckets > 0) logger.info({ buckets }, 'Abgelaufene Rate-Limit-Buckets gelöscht');
  },
};
