/**
 * Eingabeschemata des Adress-Service (AP-09).
 *
 * Grundlage sind die Vertragsschemata aus `contracts/addresses.ts` ({@link addressSchemasFor}).
 * Abweichung (Änderungswunsch an AP-00 gemeldet): In den Vertragsschemata überlebt der
 * Standardwert `status = 'assigned'` das `.partial()` von Update und Bulk-Patch – ein PATCH ohne
 * `status` würde reservierte bzw. DHCP-Adressen stillschweigend auf „vergeben“ setzen. Bis zur
 * Korrektur im Vertrag verwenden Service und Route Handler hier `status` ohne Standardwert.
 */
import 'server-only';
import { z } from 'zod';
import {
  BULK_MAX_IDS,
  CUSTOMER_WRITABLE_ADDRESS_STATUSES,
  STAFF_WRITABLE_ADDRESS_STATUSES,
  addressSchemasFor,
  createAddressCustomerInputSchema,
  createAddressStaffInputSchema,
  updateAddressCustomerInputSchema,
  updateAddressStaffInputSchema,
} from '../../contracts/addresses';
import { idSchema, versionSchema } from '../../contracts/common';
import type { UserType } from '../../contracts/enums';

const staffStatus = z.enum(STAFF_WRITABLE_ADDRESS_STATUSES).optional();
const customerStatus = z.enum(CUSTOMER_WRITABLE_ADDRESS_STATUSES).optional();

const updateStaff = updateAddressStaffInputSchema.extend({ status: staffStatus });
const updateCustomer = updateAddressCustomerInputSchema.extend({ status: customerStatus });

const patchStaff = createAddressStaffInputSchema
  .omit({ address: true })
  .partial()
  .extend({ status: staffStatus });
const patchCustomer = createAddressCustomerInputSchema
  .omit({ address: true })
  .partial()
  .extend({ status: customerStatus });

const bulkIds = z.array(idSchema).min(1).max(BULK_MAX_IDS);
const bulkOf = <P extends z.ZodType>(patch: P) =>
  z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('update'), ids: bulkIds, patch }),
    z.strictObject({ action: z.literal('release'), ids: bulkIds }),
  ]);
const bulkStaff = bulkOf(patchStaff);
const bulkCustomer = bulkOf(patchCustomer);

/** Schemata, mit denen der Service jede Eingabe erneut prüft (A §2.3 Ebene 2). */
export function serviceSchemasFor(userType: UserType) {
  const base = addressSchemasFor(userType);
  return userType === 'staff'
    ? { ...base, update: updateStaff, bulk: bulkStaff }
    : { ...base, update: updateCustomer, bulk: bulkCustomer };
}

export type ServiceUpdateInput = z.infer<typeof updateStaff> | z.infer<typeof updateCustomer>;
export type ServiceBulkInput = z.infer<typeof bulkStaff> | z.infer<typeof bulkCustomer>;
export type ServicePatch = z.infer<typeof patchStaff> | z.infer<typeof patchCustomer>;

/**
 * Body-Schemata der Route Handler: wie {@link serviceSchemasFor}, aber `version` darf fehlen,
 * wenn der Client sie als `If-Match` sendet.
 */
export function routeSchemasFor(userType: UserType) {
  const schemas = serviceSchemasFor(userType);
  return {
    ...schemas,
    update: schemas.update.extend({ version: versionSchema.optional() }),
    release: z.strictObject({ version: versionSchema.optional() }),
  };
}
