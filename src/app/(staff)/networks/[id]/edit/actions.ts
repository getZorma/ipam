'use server';

/**
 * „Netz bearbeiten“ – der einzige Schreibweg für Netzeinstellungen und Gateways (A §2.3).
 * Diese Datei importieren nur `networks/[id]/edit` und `networks/new` (dependency-cruiser:
 * `edit-network-action-is-private`); die Seite „Adressen pflegen“ kennt sie nicht.
 *
 * Rechte: `network.edit`; ändert sich die Gateway-Liste, verlangt der Service zusätzlich
 * `network.gateways` und eine frische Anmeldung (`reauth_required` → Step-up-Dialog).
 */
import { editNetworkInputSchema, type EditNetworkPreviewDto } from '@/server/contracts/networks';
import { idSchema } from '@/server/contracts/common';
import { authedAction } from '@/server/http';
import { networkService } from '@/server/services/network';
import { withMockFlag } from '../../_mocks/outcome';
import { mockPreview } from '../../_mocks/write-mocks';

const staff = { audience: 'staff', permission: 'network.edit' } as const;

/** Die Vorschau schreibt nichts; die Begründung wird erst auf der Prüfseite erfragt. */
const PREVIEW_REASON = 'Vorschau';

export const previewEditNetworkAction = authedAction(
  {
    ...staff,
    input: editNetworkInputSchema.omit({ reason: true }).extend({ id: idSchema }),
  },
  async ({ actor }, { id, ...input }) =>
    withMockFlag<EditNetworkPreviewDto>(
      () => networkService.previewEdit(actor, id, { ...input, reason: PREVIEW_REASON }),
      () => mockPreview(input),
    ),
);

export const editNetworkAction = authedAction(
  { ...staff, input: editNetworkInputSchema.extend({ id: idSchema }) },
  async ({ actor }, { id, ...input }) =>
    withMockFlag(
      async () => {
        await networkService.editNetwork(actor, id, input);
        return { id };
      },
      () => ({ id }),
    ),
);
