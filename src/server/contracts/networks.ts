/**
 * Vertrag Netze (AP-08): Netzeinstellungen, Gateways, DNS, DHCP-Bereiche.
 *
 * „Netz bearbeiten“ ist der einzige Schreibweg für Netzeinstellungen und Gateways
 * (A §2.3): `createNetwork()` und `editNetwork()`. Erforderlich sind `network.edit` und –
 * sobald sich die Gateway-Liste ändert – `network.gateways`, eine Begründung und eine
 * Authentifizierung, die höchstens {@link GATEWAY_REAUTH_MINUTES} Minuten alt ist.
 */
import { z } from 'zod';
import type { Actor, DtoFor } from '../authz/types';
import {
  type Id,
  bigCountSchema,
  cidrStringSchema,
  emptyToNull,
  hostnameSchema,
  idSchema,
  ipAddressStringSchema,
  optionalText,
  reasonSchema,
  versionSchema,
} from './common';
import { DHCP_MODES, GATEWAY_ROLES, PREFIX_ROLES, PREFIX_STATUSES } from './enums';
import { prefixCustomerDtoSchema, prefixStaffDtoSchema } from './prefixes';
import { vlanRefSchema } from './sites';

/** Re-Auth-Fenster für Gateway-Änderungen (Gesamtplan §3). */
export const GATEWAY_REAUTH_MINUTES = 15;
export const MAX_GATEWAYS_PER_NETWORK = 16;
export const MAX_DNS_SERVERS = 8;
export const MAX_DHCP_RANGES = 32;

// --- DTOs -------------------------------------------------------------------------------

/** Kunden sehen Gateways lesend (Adresse, Rolle, Gruppe, Standardroute). */
export const gatewayCustomerDtoSchema = z.object({
  id: idSchema,
  /** ID der zugehörigen Adresszeile (status = 'gateway'). */
  addressId: idSchema,
  address: z.string(),
  role: z.enum(GATEWAY_ROLES),
  groupNo: z.number().int().nullable(),
  priority: z.number().int().nullable(),
  isDefaultRoute: z.boolean(),
  sort: z.number().int(),
});
export type GatewayCustomerDto = z.infer<typeof gatewayCustomerDtoSchema>;

export const gatewayStaffDtoSchema = gatewayCustomerDtoSchema.extend({
  /** Routername. */
  device: z.string().nullable(),
  note: z.string().nullable(),
});
export type GatewayStaffDto = z.infer<typeof gatewayStaffDtoSchema>;

export const dhcpRangeDtoSchema = z.object({
  id: idSchema,
  start: z.string(),
  end: z.string(),
  size: bigCountSchema,
  description: z.string().nullable(),
});
export type DhcpRangeDto = z.infer<typeof dhcpRangeDtoSchema>;

/**
 * Was der Akteur an diesem Netz darf – vom Server berechnet, dient nur der Bedienführung
 * (A §4.2). Maßgeblich bleibt die Prüfung im Service.
 */
export const networkCapabilitiesSchema = z.object({
  canEditNetwork: z.boolean(),
  canEditGateways: z.boolean(),
  canWriteAddresses: z.boolean(),
  canAllocateAddress: z.boolean(),
  canAssignCustomer: z.boolean(),
  canSeeStaffFields: z.boolean(),
  canImportAddresses: z.boolean(),
  /** Adressfelder, die der Akteur ändern darf (Kunde: hostname, description, mac, status). */
  editableAddressFields: z.array(z.string()),
});
export type NetworkCapabilities = z.infer<typeof networkCapabilitiesSchema>;

const networkCommonShape = {
  /** Netzmaske als Text (IPv4 gepunktet). */
  netmask: z.string(),
  /** Erste/letzte nutzbare Adresse (A §3.2). */
  usableFirst: z.string(),
  usableLast: z.string(),
  vlan: vlanRefSchema.nullable(),
  dnsDomain: z.string().nullable(),
  dnsServers: z.array(z.string()),
  dhcpMode: z.enum(DHCP_MODES),
  dhcpRanges: z.array(dhcpRangeDtoSchema),
  capabilities: networkCapabilitiesSchema,
};

export const networkCustomerDtoSchema = z.object({
  prefix: prefixCustomerDtoSchema,
  ...networkCommonShape,
  gateways: z.array(gatewayCustomerDtoSchema),
  /**
   * `true`: geteiltes Netz – der Kunde hat hier nur Einzel-IPs und sieht CIDR, Maske,
   * Gateways und DNS, aber keine fremden Adressen (A §2.2, Fußnote 2).
   */
  shared: z.boolean(),
});
export type NetworkCustomerDto = z.infer<typeof networkCustomerDtoSchema>;

export const networkStaffDtoSchema = z.object({
  prefix: prefixStaffDtoSchema,
  ...networkCommonShape,
  dhcpNote: z.string().nullable(),
  gateways: z.array(gatewayStaffDtoSchema),
  /** Version der Einstellungen; `editNetwork` vergleicht `prefix.version`. */
  settingsVersion: versionSchema,
});
export type NetworkStaffDto = z.infer<typeof networkStaffDtoSchema>;

export type NetworkDtoFor<A extends Actor> = DtoFor<A, NetworkStaffDto, NetworkCustomerDto>;

// --- Eingaben ---------------------------------------------------------------------------

export const gatewayInputSchema = z.strictObject({
  address: ipAddressStringSchema,
  role: z.enum(GATEWAY_ROLES),
  /** VRRP/HSRP-Gruppe; `fhrp_member` braucht eine VIP mit gleicher Gruppe. */
  groupNo: z.number().int().min(0).max(4095).nullable().default(null),
  priority: z.number().int().min(0).max(255).nullable().default(null),
  device: optionalText(100).default(null),
  isDefaultRoute: z.boolean().default(false),
  note: optionalText(255).default(null),
});
export type GatewayInput = z.infer<typeof gatewayInputSchema>;

export const dhcpRangeInputSchema = z.strictObject({
  start: ipAddressStringSchema,
  end: ipAddressStringSchema,
  description: optionalText(255).default(null),
});
export type DhcpRangeInput = z.infer<typeof dhcpRangeInputSchema>;

/** Vollständiger Zielzustand der Einstellungen (kein Patch). */
export const networkSettingsInputSchema = z.strictObject({
  /** VLAN muss zum Standort des Netzes gehören. */
  vlanId: idSchema.nullable().default(null),
  dnsDomain: emptyToNull(hostnameSchema.nullable()).default(null),
  /** Dürfen außerhalb des Netzes liegen. */
  dnsServers: z.array(ipAddressStringSchema).max(MAX_DNS_SERVERS).default([]),
  dhcpMode: z.enum(DHCP_MODES).default('none'),
  /** z. B. Relay-Ziel. */
  dhcpNote: optionalText(255).default(null),
  dhcpRanges: z.array(dhcpRangeInputSchema).max(MAX_DHCP_RANGES).default([]),
  /** 0..n; Reihenfolge = `sort`. */
  gateways: z.array(gatewayInputSchema).max(MAX_GATEWAYS_PER_NETWORK).default([]),
});
export type NetworkSettingsInput = z.infer<typeof networkSettingsInputSchema>;

const networkBaseInputShape = {
  name: optionalText(100).default(null),
  description: optionalText(500).default(null),
  /** `null` = standortlos; hat der Elternprefix einen Standort, wird er zwingend geerbt. */
  siteId: idSchema.nullable().default(null),
  status: z.enum(PREFIX_STATUSES).default('active'),
  internalNote: optionalText(10_000).default(null),
  settings: networkSettingsInputSchema,
};

export const createNetworkInputSchema = z.strictObject({
  cidr: cidrStringSchema,
  ...networkBaseInputShape,
  /** `transfer` nur über das VPN-Modul. */
  role: z.enum(PREFIX_ROLES).default('standard'),
  /** Pflicht, sobald Gateways angegeben sind. */
  reason: reasonSchema.optional(),
});
export type CreateNetworkInput = z.infer<typeof createNetworkInputSchema>;

/** Was mit einer Adresse geschieht, die kein Gateway mehr ist (A §2.3). */
export const REMOVED_GATEWAY_MODES = ['reserve', 'release'] as const;

export const editNetworkInputSchema = z.strictObject({
  /** `prefix.version` des geladenen Netzes. */
  version: versionSchema,
  ...networkBaseInputShape,
  /** Pflichtbegründung – landet im Audit-Log. */
  reason: reasonSchema,
  /** Standard `reserve`: Adresse bleibt als „ehem. Gateway“ reserviert (keine sofortige Wiedervergabe). */
  removedGatewayMode: z.enum(REMOVED_GATEWAY_MODES).default('reserve'),
  /**
   * Bereits belegte Adressen, deren Übernahme als Gateway ausdrücklich bestätigt wurde.
   * Nie möglich bei Adressen, die einem Kunden zugewiesen sind.
   */
  confirmTakeover: z.array(ipAddressStringSchema).max(MAX_GATEWAYS_PER_NETWORK).default([]),
});
export type EditNetworkInput = z.infer<typeof editNetworkInputSchema>;

// --- Vorschau / Differenz ---------------------------------------------------------------

export const fieldChangeSchema = z.object({
  field: z.string(),
  before: z.unknown(),
  after: z.unknown(),
});

export const gatewayChangeSchema = z.object({
  change: z.enum(['added', 'removed', 'modified']),
  address: z.string(),
  before: gatewayStaffDtoSchema.partial().nullable(),
  after: gatewayInputSchema.nullable(),
});

export const gatewayConflictSchema = z.object({
  address: z.string(),
  /**
   * occupied: Adresse ist belegt – Übernahme per `confirmTakeover` möglich;
   * customer_assigned: einem Kunden zugewiesen – Übernahme nie möglich;
   * in_dhcp_range / reserved_address / outside_network / duplicate / multiple_primary /
   * member_without_vip: Regelverstöße aus A §1.2.
   */
  code: z.enum([
    'occupied',
    'customer_assigned',
    'staff_locked',
    'in_dhcp_range',
    'reserved_address',
    'outside_network',
    'duplicate',
    'multiple_primary',
    'member_without_vip',
  ]),
  /** Bei `occupied`: die belegende Adresszeile. */
  existing: z
    .object({ id: idSchema, status: z.string(), hostname: z.string().nullable() })
    .optional(),
  /** Mit `confirmTakeover` auflösbar. */
  resolvable: z.boolean(),
});
export type GatewayConflict = z.infer<typeof gatewayConflictSchema>;

export const editNetworkPreviewDtoSchema = z.object({
  fields: z.array(fieldChangeSchema),
  gateways: z.array(gatewayChangeSchema),
  dhcpRangesChanged: z.boolean(),
  dnsChanged: z.boolean(),
  /** Gateway-Liste ändert sich ⇒ Recht `network.gateways` und Re-Auth nötig. */
  gatewaysChanged: z.boolean(),
  requiresReauth: z.boolean(),
  conflicts: z.array(gatewayConflictSchema),
  /** z. B. `no_gateway` (Hinweis bei 0 Gateways). */
  warnings: z.array(z.string()),
  /** `true`, wenn `editNetwork` mit dieser Eingabe ohne Konflikt durchliefe. */
  committable: z.boolean(),
});
export type EditNetworkPreviewDto = z.infer<typeof editNetworkPreviewDtoSchema>;

// --- Service ----------------------------------------------------------------------------

export interface NetworkService {
  /** Prefix + Einstellungen + Gateways + DHCP-Bereiche. `id` = Prefix-ID des Netzes. */
  get<A extends Actor>(actor: A, id: Id): Promise<NetworkDtoFor<A>>;
  /** Legt Prefix (kind = 'network'), Einstellungen und Gateways in einer Transaktion an. */
  createNetwork(actor: Actor, input: CreateNetworkInput): Promise<NetworkStaffDto>;
  /** Differenz und Konflikte für die Prüfseite – schreibt nichts. */
  previewEdit(actor: Actor, id: Id, input: EditNetworkInput): Promise<EditNetworkPreviewDto>;
  /**
   * „Netz bearbeiten“ in einer Transaktion (Ablauf A §2.3). Wirft `ConflictError`
   * (`gateway_conflict`, details.conflicts) bei unbestätigten Konflikten und
   * `ReauthRequiredError`, wenn sich Gateways ändern und die Anmeldung zu alt ist.
   */
  editNetwork(actor: Actor, id: Id, input: EditNetworkInput): Promise<NetworkStaffDto>;
}
