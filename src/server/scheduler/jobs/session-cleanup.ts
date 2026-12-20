import 'server-only';
import { sessionService } from '../../auth/session-service';
import { logger } from '../../log';
import { deleteStaleUserTokens } from '../../repo/auth/credential-repo';
import type { ScheduledJob } from '../types';

/** Verbrauchte bzw. abgelaufene Einmal-Tokens bleiben noch einen Tag zur Nachvollziehbarkeit. */
const USER_TOKEN_GRACE_MS = 24 * 3600 * 1000;

/**
 * Abgelaufene Sessions und Einmal-Tokens löschen – Besitzer: AP-B1.
 * Abgelaufene Sessions sind schon vorher wirkungslos (`validate()` prüft die Fristen bei jedem
 * Request); der Job hält nur die Tabellen klein.
 */
export const sessionCleanupJob: ScheduledJob = {
  name: 'session-cleanup',
  intervalSeconds: 900,
  owner: 'AP-B1',
  async run() {
    const sessions = await sessionService.purgeExpired();
    const tokens = await deleteStaleUserTokens(new Date(Date.now() - USER_TOKEN_GRACE_MS));
    if (sessions > 0 || tokens > 0) {
      logger.info({ sessions, tokens }, 'Abgelaufene Sessions und Einmal-Tokens gelöscht');
    }
  },
};
