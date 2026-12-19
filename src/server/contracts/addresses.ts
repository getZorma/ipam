/**
 * Vertrag IP-Adressen (AP-09).
 *
 * Gateway-Schutz Ebene 2 (A §2.3): Die Schemata hier sind strikt und kennen weder
 * `status = 'gateway'` noch Netzfelder; unbekannte Felder führen zu 400. Betrieb und Kunden
 * haben getrennte Schemata (Kunde: nur hostname, description, mac, status assigned/reserved).
 * Ebene 3: Der Service lehnt jede Änderung an Gateway-Zeilen mit 409 `gateway_protected` ab –
 * unabhängig von der Rolle. Der Service validiert Eingaben selbst erneut mit dem Schema der
 * Zielgruppe ({@link addressSchemasFor}), egal über welchen Einstieg er aufgerufen wird.
 */
import { z } from 'zod';
import type { Actor, DtoFor } from '../authz/types';
import {
  type Id,
  type Page,
  auditStampSchema,
  bigCountSchema,
  emptyToNull,
  hostnameSchema,
  idSchema,
  ipAddressStringSchema,
  ipFamilySchema,
  isoDateTimeSchema,
  macStringSchema,
  optionalText,
  pageQuerySchema,
  refSchema,
  versionSchema,
} from './common';
import { ADDRESS_STATUSES, GATEWAY_ROLES, type UserType } from './enums';

/** Status, die über die Adresspflege gesetzt werden dürfen. */
export const STAFF_WRITABLE_ADDRESS_STATUSES = ['reserved', 'assigned', 'dhcp'] as const;
export const CUSTOMER_WRITABLE_ADDRESS_STATUSES = ['reserved', 'assigned'] as const;
/** Felder, die Kunden ändern dürfen (A §2.2, Fußnote 3). */
export const CUSTOMER_EDITABLE_ADDRESS_FIELDS = [
  'hostname',
  'description',
  'mac',
  'status',
] as const;

export const BULK_MAX_IDS = 1000;
export const ALLOCATE_MAX_COUNT = 256;

// --- DTOs -------------------------------------------------------------------------------

export const addressCustomerDtoSchema = z.object({
  id: idSchema,
  networkId: idSchema,
  family: ipFamilySchema,
  address: z.string(),
  status: z.enum(ADDRESS_STATUSES),
  hostname: z.string().nullable(),
  description: z.string().nullable(),
  mac: z.string().nullable(),
  /** Bei Gateway-Zeilen: Rolle (für Badge/Schloss). */
  gatewayRole: z.enum(GATEWAY_ROLES).nullable(),
  /** Zeile ist für den Akteur nicht änderbar (Gateway, vom Betrieb gesperrt, fremd …). */
  locked: z.boolean(),
  /** Dem (eigenen) Kunden einzeln zugewiesen. */
  assigned: z.boolean(),
  version: versionSchema,
  updatedAt: isoDateTimeSchema,
});
export type AddressCustomerDto = z.infer<typeof addressCustomerDtoSchema>;

export const addressStaffDtoSchema = addressCustomerDtoSchema.extend({
  networkCidr: z.string(),
  /** Einzel-IP-Zuweisung. */
  customer: refSchema.nullable(),
  staffLocked: z.boolean(),
  internalNote: z.string().nullable(),
  ...auditStampSchema.shape,
});
export type AddressStaffDto = z.infer<typeof addressStaffDtoSchema>;

export type AddressDtoFor<A extends Actor> = DtoFor<A, AddressStaffDto, AddressCustomerDto>;

/**
 * Zeilen der Ansicht „Adressen pflegen“ (A §4.2): belegte Adressen, zusammenhängende freie
 * Abschnitte als eine Zeile, DHCP-Bereiche als Band. „Frei“ wird immer berechnet.
 */
export const addressViewRowSchema = <T extends z.ZodType>(address: T) =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('address'), address }),
    z.object({
      type: z.literal('free'),
      start: z.string(),
      end: z.string(),
      count: bigCountSchema,
    }),
    z.object({
      type: z.literal('dhcp_range'),
      rangeId: idSchema,
      start: z.string(),
      end: z.string(),
      count: bigCountSchema,
      description: z.string().nullable(),
    }),
  ]);

export type AddressViewRow<D> =
  | { type: 'address'; address: D }
  | { type: 'free'; start: string; end: string; count: string }
  | {
      type: 'dhcp_range';
      rangeId: Id;
      start: string;
      end: string;
      count: string;
      description: string | null;
    };

export interface AddressView<D> {
  rows: AddressViewRow<D>[];
  nextCursor: string | null;
}

// --- Eingaben: Betrieb ------------------------------------------------------------------

const hostnameField = emptyToNull(hostnameSchema.nullable());
const macField = emptyToNull(macStringSchema.nullable());

export const createAddressStaffInputSchema = z.strictObject({
  address: ipAddressStringSchema,
  status: z.enum(STAFF_WRITABLE_ADDRESS_STATUSES).default('assigned'),
  hostname: hostnameField.optional(),
  description: optionalText(500).optional(),
  mac: macField.optional(),
  staffLocked: z.boolean().optional(),
  internalNote: optionalText(10_000).optional(),
});
export type CreateAddressStaffInput = z.infer<typeof createAddressStaffInputSchema>;

// `.partial()` behält den Standardwert von `status` – deshalb explizit ohne Default,
// sonst setzt jeder PATCH ohne `status` die Adresse stillschweigend auf „vergeben“.
const addressPatchStaffSchema = createAddressStaffInputSchema
  .omit({ address: true })
  .partial()
  .extend({ status: z.enum(STAFF_WRITABLE_ADDRESS_STATUSES).optional() });

export const updateAddressStaffInputSchema = addressPatchStaffSchema.extend({
  version: versionSchema,
});
export type UpdateAddressStaffInput = z.infer<typeof updateAddressStaffInputSchema>;

// --- Eingaben: Kunde --------------------------------------------------------------------

export const createAddressCustomerInputSchema = z.strictObject({
  address: ipAddressStringSchema,
  status: z.enum(CUSTOMER_WRITABLE_ADDRESS_STATUSES).default('assigned'),
  hostname: hostnameField.optional(),
  description: optionalText(500).optional(),
  mac: macField.optional(),
});
export type CreateAddressCustomerInput = z.infer<typeof createAddressCustomerInputSchema>;

const addressPatchCustomerSchema = createAddressCustomerInputSchema
  .omit({ address: true })
  .partial()
  .extend({ status: z.enum(CUSTOMER_WRITABLE_ADDRESS_STATUSES).optional() });

export const updateAddressCustomerInputSchema = addressPatchCustomerSchema.extend({
  version: versionSchema,
});
export type UpdateAddressCustomerInput = z.infer<typeof updateAddressCustomerInputSchema>;

export type CreateAddressInput = CreateAddressStaffInput | CreateAddressCustomerInput;
export type UpdateAddressInput = UpdateAddressStaffInput | UpdateAddressCustomerInput;

// --- Nächste freie IP, Bulk -------------------------------------------------------------

const allocateBase = z.strictObject({
  /** Anzahl zu belegender Adressen. */
  count: z.number().int().min(1).max(ALLOCATE_MAX_COUNT).default(1),
});

export const allocateAddressStaffInputSchema = allocateBase.extend(
  createAddressStaffInputSchema.omit({ address: true }).shape,
);
export type AllocateAddressStaffInput = z.infer<typeof allocateAddressStaffInputSchema>;

export const allocateAddressCustomerInputSchema = allocateBase.extend(
  createAddressCustomerInputSchema.omit({ address: true }).shape,
);
export type AllocateAddressCustomerInput = z.infer<typeof allocateAddressCustomerInputSchema>;

export type AllocateAddressInput = AllocateAddressStaffInput | AllocateAddressCustomerInput;

export const nextFreeAddressQuerySchema = z.object({
  count: z.coerce.number().int().min(1).max(ALLOCATE_MAX_COUNT).default(1),
});
export type NextFreeAddressQuery = z.infer<typeof nextFreeAddressQuerySchema>;

const bulkIds = z.array(idSchema).min(1).max(BULK_MAX_IDS);

export const bulkAddressStaffInputSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('update'),
    ids: bulkIds,
    patch: addressPatchStaffSchema,
  }),
  z.strictObject({ action: z.literal('release'), ids: bulkIds }),
]);
export type BulkAddressStaffInput = z.infer<typeof bulkAddressStaffInputSchema>;

export const bulkAddressCustomerInputSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('update'),
    ids: bulkIds,
    patch: addressPatchCustomerSchema,
  }),
  z.strictObject({ action: z.literal('release'), ids: bulkIds }),
]);
export type BulkAddressCustomerInput = z.infer<typeof bulkAddressCustomerInputSchema>;

export type BulkAddressInput = BulkAddressStaffInput | BulkAddressCustomerInput;

/** Alles oder nichts: Ein Fehler in einer Zeile bricht den Vorgang ab und nennt alle Fehler. */
export const bulkResultDtoSchema = z.object({ affected: z.number().int() });
export type BulkResultDto = z.infer<typeof bulkResultDtoSchema>;

/** Schemata der Zielgruppe – für Wrapper (`body: (actor) => …`) und Service. */
export function addressSchemasFor(userType: UserType) {
  return userType === 'staff'
    ? {
        create: createAddressStaffInputSchema,
        update: updateAddressStaffInputSchema,
        allocate: allocateAddressStaffInputSchema,
        bulk: bulkAddressStaffInputSchema,
      }
    : {
        create: createAddressCustomerInputSchema,
        update: updateAddressCustomerInputSchema,
        allocate: allocateAddressCustomerInputSchema,
        bulk: bulkAddressCustomerInputSchema,
      };
}

// --- Abfragen ---------------------------------------------------------------------------

export const networkAddressQuerySchema = pageQuerySchema.extend({
  status: z.enum(ADDRESS_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
});
export type NetworkAddressQuery = z.infer<typeof networkAddressQuerySchema>;

export const addressListQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().max(100).optional(),
  customerId: idSchema.optional(),
  status: z.enum(ADDRESS_STATUSES).optional(),
  siteId: idSchema.optional(),
  /** Nur einzeln zugewiesene IPs (Portal „Meine Einzel-IPs“). */
  assignedOnly: z.coerce.boolean().optional(),
});
export type AddressListQuery = z.infer<typeof addressListQuerySchema>;

export const deleteAddressInputSchema = z.strictObject({ version: versionSchema });
export type DeleteAddressInput = z.infer<typeof deleteAddressInputSchema>;

// --- Service ----------------------------------------------------------------------------

export interface AddressService {
  /** Belegte Adressen eines Netzes (in geteilten Netzen für Kunden nur die eigenen). */
  listInNetwork<A extends Actor>(
    actor: A,
    networkId: Id,
    query: NetworkAddressQuery,
  ): Promise<Page<AddressDtoFor<A>>>;
  /** Tabellenansicht inkl. freier Abschnitte und DHCP-Bändern. */
  networkView<A extends Actor>(
    actor: A,
    networkId: Id,
    query: NetworkAddressQuery,
  ): Promise<AddressView<AddressDtoFor<A>>>;
  /** Netzübergreifende Liste/Suche. */
  list<A extends Actor>(actor: A, query: AddressListQuery): Promise<Page<AddressDtoFor<A>>>;
  get<A extends Actor>(actor: A, id: Id): Promise<AddressDtoFor<A>>;

  create<A extends Actor>(
    actor: A,
    networkId: Id,
    input: CreateAddressInput,
  ): Promise<AddressDtoFor<A>>;
  /** Optimistische Sperre über `input.version`. */
  update<A extends Actor>(actor: A, id: Id, input: UpdateAddressInput): Promise<AddressDtoFor<A>>;
  /** Freigeben = hartes Löschen; Vorher-Zustand ins Audit, Kundenzuweisung in die Historie. */
  release(actor: Actor, id: Id, input: DeleteAddressInput): Promise<void>;
  bulk(actor: Actor, input: BulkAddressInput): Promise<BulkResultDto>;

  /** Vorschau der nächsten freien Adressen (überspringt Gateways und DHCP-Bereiche). */
  nextFree(actor: Actor, networkId: Id, query: NextFreeAddressQuery): Promise<string[]>;
  /** Sucht unter Netzsperre und belegt. */
  allocate<A extends Actor>(
    actor: A,
    networkId: Id,
    input: AllocateAddressInput,
  ): Promise<AddressDtoFor<A>[]>;
}
