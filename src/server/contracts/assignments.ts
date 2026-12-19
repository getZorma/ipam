/** Vertrag Kundenzuweisungen (AP-10): Netz ↔ Kunde, Einzel-IP ↔ Kunde, Historie. */
import { z } from 'zod';
import type { Actor, DtoFor } from '../authz/types';
import type { AddressStaffDto } from './addresses';
import {
  type Id,
  type Page,
  idSchema,
  ipAddressStringSchema,
  ipFamilySchema,
  isoDateTimeSchema,
  optionalText,
  pageQuerySchema,
  refSchema,
} from './common';
import { ASSIGNMENT_TARGET_TYPES } from './enums';
import type { PrefixStaffDto } from './prefixes';

export const assignInputSchema = z.strictObject({
  customerId: idSchema,
  note: optionalText(500).optional(),
});
export type AssignInput = z.infer<typeof assignInputSchema>;

export const releaseAssignmentInputSchema = z.strictObject({
  note: optionalText(500).optional(),
});
export type ReleaseAssignmentInput = z.infer<typeof releaseAssignmentInputSchema>;

export const assignmentCustomerDtoSchema = z.object({
  id: idSchema,
  targetType: z.enum(ASSIGNMENT_TARGET_TYPES),
  family: ipFamilySchema,
  /** CIDR bzw. Adresse als Text – bleibt nach Löschung des Objekts lesbar. */
  range: z.string(),
  /** Verweis, falls das Objekt noch existiert. */
  prefixId: idSchema.nullable(),
  addressId: idSchema.nullable(),
  assignedAt: isoDateTimeSchema,
  releasedAt: isoDateTimeSchema.nullable(),
});
export type AssignmentCustomerDto = z.infer<typeof assignmentCustomerDtoSchema>;

export const assignmentStaffDtoSchema = assignmentCustomerDtoSchema.extend({
  customer: refSchema,
  assignedBy: refSchema.nullable(),
  releasedBy: refSchema.nullable(),
  note: z.string().nullable(),
});
export type AssignmentStaffDto = z.infer<typeof assignmentStaffDtoSchema>;

export type AssignmentDtoFor<A extends Actor> = DtoFor<
  A,
  AssignmentStaffDto,
  AssignmentCustomerDto
>;

export const customerAssignmentQuerySchema = pageQuerySchema.extend({
  targetType: z.enum(ASSIGNMENT_TARGET_TYPES).optional(),
  /** `true` = nur laufende, `false` = nur beendete Zuweisungen. */
  active: z.coerce.boolean().optional(),
});
export type CustomerAssignmentQuery = z.infer<typeof customerAssignmentQuerySchema>;

/** „Wem gehörte Adresse X am Datum Y?“ (Abuse-/Behördenanfragen). */
export const assignmentHistoryQuerySchema = z.object({
  ip: ipAddressStringSchema,
  /** Ohne Angabe: gesamte Historie der Adresse. */
  at: isoDateTimeSchema.optional(),
});
export type AssignmentHistoryQuery = z.infer<typeof assignmentHistoryQuerySchema>;

export interface AssignmentService {
  /**
   * Weist den gesamten Teilbaum zu (`effective_customer_id` per Bereichs-Update, unter
   * Adressraum-Sperre). Verschachtelte Zuweisungen an andere Kunden → 409 `nested_assignment`.
   */
  assignPrefix(actor: Actor, prefixId: Id, input: AssignInput): Promise<PrefixStaffDto>;
  releasePrefix(actor: Actor, prefixId: Id, input: ReleaseAssignmentInput): Promise<PrefixStaffDto>;
  /** Nur in Netzen, die keinem anderen Kunden gehören (geteilte Netze); nie für Gateways. */
  assignAddress(actor: Actor, addressId: Id, input: AssignInput): Promise<AddressStaffDto>;
  releaseAddress(
    actor: Actor,
    addressId: Id,
    input: ReleaseAssignmentInput,
  ): Promise<AddressStaffDto>;

  /** Zuweisungen eines Kunden (Kundenakteure: nur eigene Mandanten, sonst 404). */
  listForCustomer<A extends Actor>(
    actor: A,
    customerId: Id,
    query: CustomerAssignmentQuery,
  ): Promise<Page<AssignmentDtoFor<A>>>;
  /** Nur Betreiber. */
  history(actor: Actor, query: AssignmentHistoryQuery): Promise<AssignmentStaffDto[]>;
}
