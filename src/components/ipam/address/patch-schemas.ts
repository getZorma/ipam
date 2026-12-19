/**
 * Eingabeschemata für Teiländerungen (PATCH/Bulk) ohne Standardwerte.
 *
 * Hintergrund: `updateAddressStaffInputSchema` und der `patch` der Bulk-Schemata entstehen aus
 * dem Anlege-Schema per `.partial()`; dessen `status` hat `.default('assigned')`, das auch
 * nach `.partial()` greift – ein reines Hostname-Update würde den Status auf „assigned“ setzen.
 * Bis `src/server/contracts/addresses.ts` das behebt (Änderungswunsch im Abschlussbericht),
 * validieren die UI-Actions mit diesen Schemata. Sie sind gleich streng (`strictObject`).
 */
import { z } from 'zod';
import {
  CUSTOMER_WRITABLE_ADDRESS_STATUSES,
  STAFF_WRITABLE_ADDRESS_STATUSES,
  createAddressCustomerInputSchema,
  createAddressStaffInputSchema,
} from '@/server/contracts/addresses';
import { idSchema, versionSchema } from '@/server/contracts/common';

const BULK_MAX_IDS = 1000;

const staffPatchShape = {
  ...createAddressStaffInputSchema.omit({ address: true }).shape,
  status: z.enum(STAFF_WRITABLE_ADDRESS_STATUSES).optional(),
};
const customerPatchShape = {
  ...createAddressCustomerInputSchema.omit({ address: true }).shape,
  status: z.enum(CUSTOMER_WRITABLE_ADDRESS_STATUSES).optional(),
};

export const updateAddressStaffPatchSchema = z.strictObject({
  ...staffPatchShape,
  version: versionSchema,
});
export const updateAddressCustomerPatchSchema = z.strictObject({
  ...customerPatchShape,
  version: versionSchema,
});

const ids = z.array(idSchema).min(1).max(BULK_MAX_IDS);

export const bulkAddressStaffPatchSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('update'), ids, patch: z.strictObject(staffPatchShape) }),
  z.strictObject({ action: z.literal('release'), ids }),
]);
export const bulkAddressCustomerPatchSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('update'), ids, patch: z.strictObject(customerPatchShape) }),
  z.strictObject({ action: z.literal('release'), ids }),
]);
