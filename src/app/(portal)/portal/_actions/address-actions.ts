'use server';

/**
 * Server Actions der Adresspflege im Kundenportal. Nur Kundenakteure (`audience: 'customer'`),
 * nur die Eingabeschemata für Kunden (strikt: hostname, description, mac, status). Es gibt hier
 * keine Netz-, Gateway- oder Verwaltungsaktion. Mandant und IDs prüft der Service am Objekt.
 */
import { z } from 'zod';
import {
  bulkAddressCustomerPatchSchema,
  updateAddressCustomerPatchSchema,
} from '@/components/ipam/address/patch-schemas';
import {
  allocateAddressCustomerInputSchema,
  createAddressCustomerInputSchema,
  deleteAddressInputSchema,
  nextFreeAddressQuerySchema,
} from '@/server/contracts/addresses';
import { idSchema } from '@/server/contracts/common';
import { authedAction } from '@/server/http';
import { addressService } from '@/server/services/address';
import { mockCustomerAddresses } from '../_mocks';
import { withMockFlag } from '../_mocks/outcome';

const customer = { audience: 'customer' } as const;

const mockAddress = (address: string, patch: object = {}) => ({
  ...mockCustomerAddresses[0]!,
  id: 9000 + Number(address.split('.').pop() ?? 0),
  address,
  hostname: null,
  description: null,
  mac: null,
  ...patch,
  version: 1,
});

export const updateAddressAction = authedAction(
  {
    ...customer,
    permission: ['address.write', 'address.edit_assigned'],
    input: updateAddressCustomerPatchSchema.extend({ id: idSchema }),
  },
  async ({ actor }, { id, ...patch }) =>
    withMockFlag(
      () => addressService.update(actor, id, patch),
      () => ({
        ...(mockCustomerAddresses.find((address) => address.id === id) ??
          mockCustomerAddresses[0]!),
        ...patch,
      }),
    ),
);

export const releaseAddressAction = authedAction(
  {
    ...customer,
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
  { ...customer, permission: 'address.write', input: bulkAddressCustomerPatchSchema },
  async ({ actor }, input) =>
    withMockFlag(
      () => addressService.bulk(actor, input),
      () => ({ affected: input.ids.length }),
    ),
);

export const createAddressAction = authedAction(
  {
    ...customer,
    permission: 'address.write',
    input: createAddressCustomerInputSchema.extend({ networkId: idSchema }),
  },
  async ({ actor }, { networkId, ...input }) =>
    withMockFlag(
      () => addressService.create(actor, networkId, input),
      () => mockAddress(input.address, input),
    ),
);

export const allocateAddressAction = authedAction(
  {
    ...customer,
    permission: 'address.allocate',
    input: allocateAddressCustomerInputSchema.extend({ networkId: idSchema }),
  },
  async ({ actor }, { networkId, ...input }) =>
    withMockFlag(
      () => addressService.allocate(actor, networkId, input),
      () =>
        Array.from({ length: input.count }, (_, index) =>
          mockAddress(`10.1.1.${1 + index}`, input),
        ),
    ),
);

export const nextFreeAddressAction = authedAction(
  {
    ...customer,
    permission: 'address.allocate',
    input: z.object({ networkId: idSchema }).extend(nextFreeAddressQuerySchema.shape),
  },
  async ({ actor }, { networkId, ...query }) =>
    withMockFlag(
      () => addressService.nextFree(actor, networkId, query),
      () => Array.from({ length: Math.min(query.count, 5) }, (_, index) => `10.1.1.${1 + index}`),
    ),
);
