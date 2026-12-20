/**
 * Vertrag VPN (AP-B4) – nur Dokumentation von Site-to-Site-Tunneln (Gesamtplan §1, §5):
 * Tunnel, Endpunkte, Routen, automatische Transfernetz-Vergabe aus einem Pool,
 * Überschneidungserkennung. Keine Konfig-Erzeugung, keine Secrets, keine Agenten.
 * Kunden sehen das Modul nicht.
 */
import { z } from 'zod';
import type { Actor } from '../authz/types';
import {
  type Id,
  type Page,
  auditStampSchema,
  cidrStringSchema,
  emptyToNull,
  idSchema,
  ipAddressStringSchema,
  ipFamilySchema,
  optionalText,
  pageQuerySchema,
  reasonSchema,
  versionSchema,
} from './common';
import {
  VPN_ROUTE_DIRECTIONS,
  VPN_ROUTE_KINDS,
  VPN_ROUTING_MODES,
  VPN_SIDES,
  VPN_TUNNEL_STATUSES,
  VPN_TUNNEL_TYPES,
} from './enums';
import { usageDtoSchema } from './prefixes';
import { siteRefSchema } from './sites';

const prefixRefSchema = z.object({ id: idSchema, cidr: z.string() });

// --- Transfernetz-Pools -----------------------------------------------------------------

export const vpnPoolDtoSchema = z.object({
  id: idSchema,
  name: z.string(),
  /** Container-Prefix im IP-Baum. */
  prefix: prefixRefSchema,
  family: ipFamilySchema,
  allocPrefixLen: z.number().int(),
  isDefault: z.boolean(),
  description: z.string().nullable(),
  usage: usageDtoSchema.optional(),
  ...auditStampSchema.shape,
});
export type VpnPoolDto = z.infer<typeof vpnPoolDtoSchema>;

export const createVpnPoolInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  /** Bestehender Container; alternativ `cidr`, dann wird der Container angelegt. */
  prefixId: idSchema.optional(),
  cidr: cidrStringSchema.optional(),
  /** IPv4: 30 oder 31; IPv6: 64, 126 oder 127. */
  allocPrefixLen: z.number().int().min(1).max(127),
  isDefault: z.boolean().default(false),
  description: optionalText(500).default(null),
});
export type CreateVpnPoolInput = z.infer<typeof createVpnPoolInputSchema>;

export const updateVpnPoolInputSchema = createVpnPoolInputSchema
  .omit({ prefixId: true, cidr: true })
  .partial()
  // ohne Defaults: ein PATCH darf `isDefault`/`description` nicht stillschweigend zurücksetzen
  .extend({ isDefault: z.boolean().optional(), description: optionalText(500).optional() });
export type UpdateVpnPoolInput = z.infer<typeof updateVpnPoolInputSchema>;

// --- Tunnel -----------------------------------------------------------------------------

export const vpnEndpointInputSchema = z.strictObject({
  deviceName: optionalText(100).default(null),
  /** Gateway des Standorts, das den Tunnel terminiert (optional). */
  gatewayId: idSchema.nullable().default(null),
  /** FQDN oder IP. */
  publicEndpoint: optionalText(255).default(null),
  port: z.number().int().min(1).max(65535).nullable().default(null),
  /** Wird bei automatischer Vergabe gesetzt (Seite a = erste, b = zweite Adresse). */
  tunnelIp: emptyToNull(ipAddressStringSchema.nullable()).default(null),
  /** WireGuard-Public-Key (Base64, 44 Zeichen) – nie ein privater Schlüssel. */
  publicKey: emptyToNull(
    z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9+/]{43}=$/, { message: 'invalid_wireguard_public_key' })
      .nullable(),
  ).default(null),
  ikeId: optionalText(255).default(null),
  asn: z.number().int().min(1).max(4_294_967_295).nullable().default(null),
  keepalive: z.number().int().min(0).max(65535).nullable().default(null),
});
export type VpnEndpointInput = z.infer<typeof vpnEndpointInputSchema>;

export const vpnEndpointDtoSchema = vpnEndpointInputSchema.extend({
  id: idSchema,
  side: z.enum(VPN_SIDES),
  site: siteRefSchema,
});
export type VpnEndpointDto = z.infer<typeof vpnEndpointDtoSchema>;

export const vpnRouteInputSchema = z
  .strictObject({
    direction: z.enum(VPN_ROUTE_DIRECTIONS),
    kind: z.enum(VPN_ROUTE_KINDS),
    /** kind = 'site_prefix'. */
    prefixId: idSchema.nullable().default(null),
    /** kind = 'custom'. */
    cidr: emptyToNull(cidrStringSchema.nullable()).default(null),
    metric: z.number().int().min(0).max(4_294_967_295).nullable().default(null),
  })
  .refine((v) => (v.kind === 'site_prefix' ? v.prefixId !== null : v.cidr !== null), {
    message: 'route_target_required',
  });
export type VpnRouteInput = z.infer<typeof vpnRouteInputSchema>;

export const vpnRouteDtoSchema = z.object({
  id: idSchema,
  direction: z.enum(VPN_ROUTE_DIRECTIONS),
  kind: z.enum(VPN_ROUTE_KINDS),
  prefix: prefixRefSchema.nullable(),
  /** Wirksames CIDR (aus Prefix oder `custom`). */
  cidr: z.string(),
  metric: z.number().int().nullable(),
  /** Überschneidung bewusst akzeptiert (NAT). */
  nat: z.boolean(),
});
export type VpnRouteDto = z.infer<typeof vpnRouteDtoSchema>;

export const vpnTunnelDtoSchema = z.object({
  id: idSchema,
  name: z.string(),
  type: z.enum(VPN_TUNNEL_TYPES),
  siteA: siteRefSchema,
  siteB: siteRefSchema,
  status: z.enum(VPN_TUNNEL_STATUSES),
  pool: z.object({ id: idSchema, name: z.string() }).nullable(),
  transferPrefix: prefixRefSchema.nullable(),
  routing: z.enum(VPN_ROUTING_MODES),
  transit: z.boolean(),
  mtu: z.number().int().nullable(),
  /** Freitext „PSK liegt in …“. */
  secretLocation: z.string().nullable(),
  notes: z.string().nullable(),
  endpoints: z.object({ a: vpnEndpointDtoSchema, b: vpnEndpointDtoSchema }),
  routes: z.array(vpnRouteDtoSchema),
  /** Offene Überschneidungen dieses Tunnels. */
  conflictCount: z.number().int(),
  version: versionSchema,
  ...auditStampSchema.shape,
});
export type VpnTunnelDto = z.infer<typeof vpnTunnelDtoSchema>;

const tunnelBaseShape = {
  name: z.string().trim().min(1).max(100),
  type: z.enum(VPN_TUNNEL_TYPES),
  status: z.enum(VPN_TUNNEL_STATUSES).default('planned'),
  routing: z.enum(VPN_ROUTING_MODES).default('static'),
  transit: z.boolean().default(false),
  mtu: z.number().int().min(576).max(9216).nullable().default(null),
  secretLocation: optionalText(255).default(null),
  notes: optionalText(10_000).default(null),
  endpoints: z.strictObject({ a: vpnEndpointInputSchema, b: vpnEndpointInputSchema }),
  routes: z.array(vpnRouteInputSchema).max(256).default([]),
  /**
   * Überschneidungen blockieren standardmäßig. Mit Begründung kann NetAdmin überschreiben:
   * betroffene Routen erhalten `nat = true`, Audit `vpn.overlap.overridden`.
   */
  overrideConflicts: z.strictObject({ reason: reasonSchema }).optional(),
};

/** Transfernetz: `auto` aus Pool, `manual` mit Überschneidungsprüfung oder `none`. */
export const transferNetworkInputSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('auto'),
    /** Ohne Angabe: Standardpool der Familie. */
    poolId: idSchema.optional(),
    family: ipFamilySchema.default(4),
  }),
  z.strictObject({ mode: z.literal('manual'), cidr: cidrStringSchema }),
  z.strictObject({ mode: z.literal('none') }),
]);
export type TransferNetworkInput = z.infer<typeof transferNetworkInputSchema>;

export const createVpnTunnelInputSchema = z.strictObject({
  ...tunnelBaseShape,
  siteAId: idSchema,
  siteBId: idSchema,
  transferNetwork: transferNetworkInputSchema.default({ mode: 'auto', family: 4 }),
});
export type CreateVpnTunnelInput = z.infer<typeof createVpnTunnelInputSchema>;

/** Standorte und Transfernetz eines Tunnels sind nach dem Anlegen nicht änderbar. */
export const updateVpnTunnelInputSchema = z.strictObject({
  ...tunnelBaseShape,
  version: versionSchema,
});
export type UpdateVpnTunnelInput = z.infer<typeof updateVpnTunnelInputSchema>;

export const vpnTunnelListQuerySchema = pageQuerySchema.extend({
  siteId: idSchema.optional(),
  status: z.enum(VPN_TUNNEL_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
});
export type VpnTunnelListQuery = z.infer<typeof vpnTunnelListQuerySchema>;

// --- Überschneidungen (B §2.4) ----------------------------------------------------------

export const vpnConflictDtoSchema = z.object({
  /** `direct`: Standort A gegen B eines Tunnels; `transitive`: über Transit-Tunnel verbunden. */
  kind: z.enum(['direct', 'transitive']),
  tunnelIds: z.array(idSchema),
  siteA: siteRefSchema,
  siteB: siteRefSchema,
  cidrA: z.string(),
  cidrB: z.string(),
  prefixAId: idSchema.nullable(),
  prefixBId: idSchema.nullable(),
  /** Per Begründung akzeptiert (NAT). */
  overridden: z.boolean(),
});
export type VpnConflictDto = z.infer<typeof vpnConflictDtoSchema>;

/**
 * Nicht blockierende Hinweise in der Antwort auf das Anlegen eines Prefix bzw. Netzes
 * (`POST /v1/prefixes`, `POST /v1/networks`, `POST /v1/prefixes/{id}/allocate`). Das Feld
 * `warnings` fehlt, wenn es nichts zu melden gibt. `vpnConflicts`: offene Überschneidungen mit
 * per VPN verbundenen Standorten, an denen der neue Prefix beteiligt ist – das Netz ist
 * trotzdem angelegt; die VPN-Konfliktseite listet sie weiter.
 */
export const prefixWarningsSchema = z.object({
  vpnConflicts: z.array(vpnConflictDtoSchema),
});
export type PrefixWarnings = z.infer<typeof prefixWarningsSchema>;

export interface VpnService {
  listPools(actor: Actor): Promise<VpnPoolDto[]>;
  createPool(actor: Actor, input: CreateVpnPoolInput): Promise<VpnPoolDto>;
  updatePool(actor: Actor, id: Id, input: UpdateVpnPoolInput): Promise<VpnPoolDto>;
  /** Abgelehnt, solange Tunnel den Pool verwenden. */
  deletePool(actor: Actor, id: Id): Promise<void>;

  listTunnels(actor: Actor, query: VpnTunnelListQuery): Promise<Page<VpnTunnelDto>>;
  getTunnel(actor: Actor, id: Id): Promise<VpnTunnelDto>;
  /**
   * In einer Transaktion: Transfernetz über `prefixService.allocate()` (kind = 'network',
   * role = 'transfer', ohne Standort), Tunnel verknüpfen, `tunnelIp` beider Seiten setzen.
   * Überschneidungen → 409 `vpn_overlap` (details.conflicts), außer `overrideConflicts`.
   */
  createTunnel(actor: Actor, input: CreateVpnTunnelInput): Promise<VpnTunnelDto>;
  updateTunnel(actor: Actor, id: Id, input: UpdateVpnTunnelInput): Promise<VpnTunnelDto>;
  /** Nur im Status `decommissioned`; gibt das Transfernetz frei. */
  deleteTunnel(actor: Actor, id: Id, input: { version: number }): Promise<void>;

  /** Alle offenen Überschneidungen (Seite „VPN → Konflikte“). */
  listConflicts(actor: Actor): Promise<VpnConflictDto[]>;
  /**
   * Hook für den Prefix-Service: Konflikte, die ein neuer/geänderter Prefix an einem per VPN
   * verbundenen Standort auslösen würde. Verdrahtung in Welle 3.
   */
  checkPrefixConflicts(actor: Actor, siteId: Id, cidr: string): Promise<VpnConflictDto[]>;
  /** Tunnel eines Standorts (Reiter „VPN“ der Standortseite). */
  listForSite(actor: Actor, siteId: Id): Promise<VpnTunnelDto[]>;
}
