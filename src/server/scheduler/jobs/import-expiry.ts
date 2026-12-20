import 'server-only';
import { logger } from '../../log';
import { expireImportJobsNow } from '../../services/import';
import type { ScheduledJob } from '../types';

/**
 * Nicht übernommene Import-Jobs ablaufen lassen (Status `expired`, Nutzdaten gelöscht) und
 * Jobs nach 30 Tagen entfernen (AP-16). Idempotent.
 */
export const importExpiryJob: ScheduledJob = {
  name: 'import-expiry',
  intervalSeconds: 3600,
  owner: 'AP-16',
  async run() {
    const { expired, deleted } = await expireImportJobsNow();
    if (expired || deleted) logger.info({ expired, deleted }, 'import jobs cleaned up');
  },
};
