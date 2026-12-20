/** Vertrag Kunden/Mandanten (AP-04). */
import { z } from 'zod';
import type { Actor, DtoFor } from '../authz/types';
import {
  type Id,
  type Page,
  auditStampSchema,
  emailSchema,
  emptyToNull,
  idSchema,
  isoDateTimeSchema,
  optionalText,
  pageQuerySchema,
} from './common';
import { CUSTOMER_STATUSES } from './enums';

/** Kundensicht: nur der eigene Mandant, ohne interne Felder. */
export const customerCustomerDtoSchema = z.object({
  id: idSchema,
  customerNo: z.string(),
  name: z.string(),
});
export type CustomerCustomerDto = z.infer<typeof customerCustomerDtoSchema>;

export const customerStaffDtoSchema = customerCustomerDtoSchema.extend({
  status: z.enum(CUSTOMER_STATUSES),
  contactEmail: z.string().nullable(),
  /** 2FA für alle Benutzer dieses Kunden erzwingen (Standard: aus). */
  require2fa: z.boolean(),
  /** Nie in Kunden-DTOs. */
  internalNote: z.string().nullable(),
  prefixCount: z.number().int().optional(),
  addressCount: z.number().int().optional(),
  userCount: z.number().int().optional(),
  deletedAt: isoDateTimeSchema.nullable(),
  ...auditStampSchema.shape,
});
export type CustomerStaffDto = z.infer<typeof customerStaffDtoSchema>;

export type CustomerDtoFor<A extends Actor> = DtoFor<A, CustomerStaffDto, CustomerCustomerDto>;

export const createCustomerInputSchema = z.strictObject({
  customerNo: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, { message: 'invalid_customer_no' }),
  name: z.string().trim().min(1).max(200),
  status: z.enum(CUSTOMER_STATUSES).default('active'),
  contactEmail: emptyToNull(emailSchema.nullable()).optional(),
  require2fa: z.boolean().default(false),
  internalNote: optionalText(10_000).optional(),
});
export type CreateCustomerInput = z.infer<typeof createCustomerInputSchema>;

// `.partial()` behält Defaults – ohne Überschreiben würde jedes Teil-Update den Kunden
// entsperren und die 2FA-Pflicht löschen.
export const updateCustomerInputSchema = createCustomerInputSchema.partial().extend({
  status: z.enum(CUSTOMER_STATUSES).optional(),
  require2fa: z.boolean().optional(),
});
export type UpdateCustomerInput = z.infer<typeof updateCustomerInputSchema>;

export const customerListQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().max(100).optional(),
  status: z.enum(CUSTOMER_STATUSES).optional(),
  includeDeleted: z.coerce.boolean().optional(),
});
export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;

export interface CustomerService {
  list<A extends Actor>(actor: A, query: CustomerListQuery): Promise<Page<CustomerDtoFor<A>>>;
  /** Auswahlliste (Zuweisungsdialoge); für Kundenakteure nur die eigenen Mandanten. */
  listAll(actor: Actor): Promise<CustomerCustomerDto[]>;
  get<A extends Actor>(actor: A, id: Id): Promise<CustomerDtoFor<A>>;
  create(actor: Actor, input: CreateCustomerInput): Promise<CustomerStaffDto>;
  /** `status = 'suspended'` beendet alle Sessions der Kundenbenutzer (→ sessionService). */
  update(actor: Actor, id: Id, input: UpdateCustomerInput): Promise<CustomerStaffDto>;
  /** Soft-Delete; abgelehnt, solange Netze oder Einzel-IPs zugewiesen sind. */
  remove(actor: Actor, id: Id): Promise<void>;
  restore(actor: Actor, id: Id): Promise<CustomerStaffDto>;
}
