'use server';

/**
 * „Netz anlegen“ – gleiches Formular wie „Netz bearbeiten“, Schreibweg `createNetwork()`.
 * Wird nur von `networks/new` importiert (Regel `edit-network-action-is-private`).
 * Mit Gateways verlangt der Service zusätzlich `network.gateways`, Begründung und Re-Auth.
 */
import { createNetworkInputSchema } from '@/server/contracts/networks';
import { authedAction } from '@/server/http';
import { networkService } from '@/server/services/network';

export const createNetworkAction = authedAction(
  { audience: 'staff', permission: 'prefix.write', input: createNetworkInputSchema },
  async ({ actor }, input) => ({
    value: { id: (await networkService.createNetwork(actor, input)).prefix.id },
  }),
);
