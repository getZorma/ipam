import 'server-only';
import type { VpnService } from '../contracts/vpn';
import { notImplementedService } from '../errors';

/**
 * Vertrags-Stub aus AP-00: jede Methode wirft `not implemented: AP-B4`.
 * AP-B4 ersetzt diese Datei durch die Implementierung (Export-Name und Typ bleiben).
 */
export const vpnService: VpnService = notImplementedService<VpnService>('AP-B4', 'vpnService');
