'use server';

/**
 * „Netz anlegen“ – gleiches Formular wie „Netz bearbeiten“, Schreibweg `createNetwork()`.
 * Wird nur von `networks/new` importiert (Regel `edit-network-action-is-private`).
 * Mit Gateways verlangt der Service zusätzlich `network.gateways`, Begründung und Re-Auth.
 */
import { createNetworkInputSchema } from '@/server/contracts/networks';
import { authedAction } from '@/server/http';
import { networkService } from '@/server/services/network';
import { vpnConflictsForPrefix } from '@/server/services/vpn/prefix-warnings';

export const createNetworkAction = authedAction(
  { audience: 'staff', permission: 'prefix.write', input: createNetworkInputSchema },
  async ({ actor }, input) => {
    const { prefix } = await networkService.createNetwork(actor, input);
    // Überschneidung mit einem per VPN verbundenen Standort: Hinweis, kein Fehler.
    const vpnConflicts = (await vpnConflictsForPrefix(actor, prefix)).length;
    return { value: { id: prefix.id, vpnConflicts } };
  },
);
