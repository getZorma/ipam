'use server';

/**
 * Server Actions der Adresspflege im Kundenportal. Nur Kundenakteure (`audience: 'customer'`),
 * nur die Eingabeschemata für Kunden (strikt: hostname, description, mac, status). Es gibt hier
 * keine Netz-, Gateway- oder Verwaltungsaktion. Mandant und IDs prüft der Service am Objekt.
 */
import { z } from 'zod';
import {
  allocateAddressCustomerInputSchema,
  bulkAddressCustomerInputSchema,
  updateAddressCustomerInputSchema,
  createAddressCustomerInputSchema,
  deleteAddressInputSchema,
  nextFreeAddressQuerySchema,
} from '@/server/contracts/addresses';
import { idSchema } from '@/server/contracts/common';
import { authedAction } from '@/server/http';
import { addressService } from '@/server/services/address';

const customer = { audience: 'customer' } as const;

export const updateAddressAction = authedAction(
  {
    ...customer,
    permission: ['address.write', 'address.edit_assigned'],
    input: updateAddressCustomerInputSchema.extend({ id: idSchema }),
  },
  async ({ actor }, { id, ...patch }) => ({ value: await addressService.update(actor, id, patch) }),
);

export const releaseAddressAction = authedAction(
  {
    ...customer,
    permission: 'address.write',
    input: deleteAddressInputSchema.extend({ id: idSchema }),
  },
  async ({ actor }, { id, version }) => {
    await addressService.release(actor, id, { version });
    return { value: null };
  },
);

export const bulkAddressAction = authedAction(
  { ...customer, permission: 'address.write', input: bulkAddressCustomerInputSchema },
  async ({ actor }, input) => ({ value: await addressService.bulk(actor, input) }),
);

export const createAddressAction = authedAction(
  {
    ...customer,
    permission: 'address.write',
    input: createAddressCustomerInputSchema.extend({ networkId: idSchema }),
  },
  async ({ actor }, { networkId, ...input }) => ({
    value: await addressService.create(actor, networkId, input),
  }),
);

export const allocateAddressAction = authedAction(
  {
    ...customer,
    permission: 'address.allocate',
    input: allocateAddressCustomerInputSchema.extend({ networkId: idSchema }),
  },
  async ({ actor }, { networkId, ...input }) => ({
    value: await addressService.allocate(actor, networkId, input),
  }),
);

export const nextFreeAddressAction = authedAction(
  {
    ...customer,
    permission: 'address.allocate',
    input: z.object({ networkId: idSchema }).extend(nextFreeAddressQuerySchema.shape),
  },
  async ({ actor }, { networkId, ...query }) => ({
    value: await addressService.nextFree(actor, networkId, query),
  }),
);
