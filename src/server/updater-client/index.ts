import 'server-only';
import type { UpdaterApi } from '@zorma-ipam/updater-contract';
import { notImplementedService } from '../errors';

/**
 * Client der Updater-HTTP-API (HMAC-signiert, `UPDATER_URL`, `UPDATER_TOKEN_FILE`).
 * Vertrags-Stub aus AP-00; AP-B8 implementiert ihn mit `signRequest()` aus dem Vertragspaket.
 */
export const updaterClient: UpdaterApi = notImplementedService<UpdaterApi>(
  'AP-B8',
  'updaterClient',
);
