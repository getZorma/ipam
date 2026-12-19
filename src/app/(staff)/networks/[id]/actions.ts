'use server';

/**
 * Server Actions der Seite „Adressen pflegen“ (`/networks/[id]`). Dünn: Wrapper → Service.
 * Netzeinstellungen und Gateways gehören NICHT hierher – dafür gibt es nur
 * `networks/[id]/edit/actions.ts` (Regel `edit-network-action-is-private`).
 * IDs und Mandant aus dem Client werden nie übernommen; der Service prüft am geladenen Objekt.
 */
import { z } from 'zod';
import {
  allocateAddressStaffInputSchema,
  createAddressStaffInputSchema,
  deleteAddressInputSchema,
  nextFreeAddressQuerySchema,
} from '@/server/contracts/addresses';
import { idSchema } from '@/server/contracts/common';
import {
  bulkAddressStaffPatchSchema,
  updateAddressStaffPatchSchema,
} from '@/components/ipam/address/patch-schemas';
import { authedAction } from '@/server/http';
import { addressService } from '@/server/services/address';
import { withMockFlag } from '../_mocks/outcome';
import { mockNewAddress, mockUpdatedAddress } from '../_mocks/write-mocks';

const staff = { audience: 'staff' } as const;

export const updateAddressAction = authedAction(
  {
    ...staff,
    permission: ['address.write', 'address.edit_assigned'],
    input: updateAddressStaffPatchSchema.extend({ id: idSchema }),
  },
  async ({ actor }, { id, ...patch }) =>
    withMockFlag(
      () => addressService.update(actor, id, patch),
      () => mockUpdatedAddress(id, patch as never),
    ),
);

export const releaseAddressAction = authedAction(
  {
    ...staff,
    permission: 'address.write',
    input: deleteAddressInputSchema.extend({ id: idSchema }),
  },
  async ({ actor }, { id, version }) =>
    withMockFlag(
      async () => {
        await addressService.release(actor, id, { version });
        return null;
      },
      () => null,
    ),
);

export const bulkAddressAction = authedAction(
  { ...staff, permission: 'address.write', input: bulkAddressStaffPatchSchema },
  async ({ actor }, input) =>
    withMockFlag(
      () => addressService.bulk(actor, input),
      () => ({ affected: input.ids.length }),
    ),
);

export const createAddressAction = authedAction(
  {
    ...staff,
    permission: 'address.write',
    input: createAddressStaffInputSchema.extend({ networkId: idSchema }),
  },
  async ({ actor }, { networkId, ...input }) =>
    withMockFlag(
      () => addressService.create(actor, networkId, input),
      () => mockNewAddress(input.address, input as never),
    ),
);

export const allocateAddressAction = authedAction(
  {
    ...staff,
    permission: 'address.allocate',
    input: allocateAddressStaffInputSchema.extend({ networkId: idSchema }),
  },
  async ({ actor }, { networkId, ...input }) =>
    withMockFlag(
      () => addressService.allocate(actor, networkId, input),
      () =>
        Array.from({ length: input.count }, (_, index) =>
          mockNewAddress(`10.1.3.${4 + index}`, input as never),
        ),
    ),
);

export const nextFreeAddressAction = authedAction(
  {
    ...staff,
    permission: 'address.allocate',
    input: z.object({ networkId: idSchema }).extend(nextFreeAddressQuerySchema.shape),
  },
  async ({ actor }, { networkId, ...query }) =>
    withMockFlag(
      () => addressService.nextFree(actor, networkId, query),
      () => Array.from({ length: Math.min(query.count, 5) }, (_, index) => `10.1.3.${4 + index}`),
    ),
);
