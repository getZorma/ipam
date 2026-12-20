import 'server-only';
import { getEnv } from '../../config/env';
import { runScheduledUpdateCheck } from '../../services/update';
import type { ScheduledJob } from '../types';

/**
 * Täglicher Update-Check (Plan B §3.3): lädt den Kanal-Index und merkt das Ergebnis in
 * `system_state.update_check` für den Banner. Überträgt keine Installationsdaten und ist über
 * `UPDATE_CHECK_ENABLED=false` abschaltbar. Fehler (z. B. kein Internet) werden im Zustand
 * festgehalten, nicht geworfen.
 */
export const updateCheckJob: ScheduledJob = {
  name: 'update-check',
  intervalSeconds: 86400,
  owner: 'AP-B8',
  async run() {
    if (!getEnv().UPDATE_CHECK_ENABLED) return;
    await runScheduledUpdateCheck();
  },
};
