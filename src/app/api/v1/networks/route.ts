// AP-08 – Netz inkl. Einstellungen und Gateways anlegen (siehe src/server/contracts/api-routes.ts).
import { createNetworkInputSchema } from '@/server/contracts/networks';
import { created, withApi } from '@/server/http/wrappers';
import { networkService } from '@/server/services/network';
import { withVpnWarnings } from '@/server/services/vpn/prefix-warnings';

/** Netz inkl. Einstellungen und Gateways anlegen */
export const POST = withApi(
  { permission: 'prefix.write', audience: 'staff', body: createNetworkInputSchema },
  async ({ actor, body }) => {
    const network = await networkService.createNetwork(actor, body);
    // Überschneidung mit einem per VPN verbundenen Standort: Hinweis, kein Fehler.
    return created(
      await withVpnWarnings(actor, network, network.prefix),
      `/api/v1/networks/${network.prefix.id}`,
    );
  },
);
