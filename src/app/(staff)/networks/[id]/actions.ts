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
  bulkAddressStaffInputSchema,
  createAddressStaffInputSchema,
  deleteAddressInputSchema,
  nextFreeAddressQuerySchema,
  updateAddressStaffInputSchema,
} from '@/server/contracts/addresses';
import { idSchema } from '@/server/contracts/common';
import { authedAction } from '@/server/http';
import { addressService } from '@/server/services/address';
import { auditService } from '@/server/services/audit';

const staff = { audience: 'staff' } as const;
const ADDRESS_HISTORY_LIMIT = 20;

export const updateAddressAction = authedAction(
  {
    ...staff,
    permission: ['address.write', 'address.edit_assigned'],
    input: updateAddressStaffInputSchema.extend({ id: idSchema }),
  },
  async ({ actor }, { id, ...patch }) => ({ value: await addressService.update(actor, id, patch) }),
);

export const releaseAddressAction = authedAction(
  {
    ...staff,
    permission: 'address.write',
    input: deleteAddressInputSchema.extend({ id: idSchema }),
  },
  async ({ actor }, { id, version }) => {
    await addressService.release(actor, id, { version });
    return { value: null };
  },
);

export const bulkAddressAction = authedAction(
  { ...staff, permission: 'address.write', input: bulkAddressStaffInputSchema },
  async ({ actor }, input) => ({ value: await addressService.bulk(actor, input) }),
);

export const createAddressAction = authedAction(
  {
    ...staff,
    permission: 'address.write',
    input: createAddressStaffInputSchema.extend({ networkId: idSchema }),
  },
  async ({ actor }, { networkId, ...input }) => ({
    value: await addressService.create(actor, networkId, input),
  }),
);

export const allocateAddressAction = authedAction(
  {
    ...staff,
    permission: 'address.allocate',
    input: allocateAddressStaffInputSchema.extend({ networkId: idSchema }),
  },
  async ({ actor }, { networkId, ...input }) => ({
    value: await addressService.allocate(actor, networkId, input),
  }),
);

export const nextFreeAddressAction = authedAction(
  {
    ...staff,
    permission: 'address.allocate',
    input: z.object({ networkId: idSchema }).extend(nextFreeAddressQuerySchema.shape),
  },
  async ({ actor }, { networkId, ...query }) => ({
    value: await addressService.nextFree(actor, networkId, query),
  }),
);

/** Verlauf einer Adresse für die Seitenleiste; Sichtbarkeit und Recht prüft der Audit-Service. */
export const addressHistoryAction = authedAction(
  { ...staff, permission: 'history.read', input: z.strictObject({ id: idSchema }) },
  async ({ actor }, { id }) => ({
    value: (await auditService.history(actor, 'address', id, { limit: ADDRESS_HISTORY_LIMIT }))
      .items,
  }),
);
