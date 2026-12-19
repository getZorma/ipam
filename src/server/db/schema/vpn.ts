/**
 * VPN – nur Dokumentation von Site-to-Site-Tunneln (Gesamtplan §1, B §2.2 ohne Phase 2/3).
 * Transfernetze sind normale Prefixe (kind = 'network', role = 'transfer'), vergeben über
 * `prefixService.allocate()`. Private Schlüssel werden nicht gespeichert.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  smallint,
  text,
  tinyint,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import {
  VPN_ROUTE_DIRECTIONS,
  VPN_ROUTE_KINDS,
  VPN_ROUTING_MODES,
  VPN_SIDES,
  VPN_TUNNEL_STATUSES,
  VPN_TUNNEL_TYPES,
} from '../../contracts/enums';
import { auditCols, binary16, createdCols, familyCol, pk, ref, versionCol } from './_columns';
import { sites } from './core';
import { networkGateways, prefixes } from './ipam';

/** Pool = Container-Prefix im IP-Baum, aus dem Transfernetze fester Länge vergeben werden. */
export const vpnTransferPools = mysqlTable(
  'vpn_transfer_pools',
  {
    id: pk(),
    name: varchar('name', { length: 100 }).notNull(),
    prefixId: ref('prefix_id')
      .notNull()
      .references(() => prefixes.id),
    family: familyCol(),
    /** z. B. 31 oder 30 (IPv4) bzw. 127 oder 64 (IPv6). */
    allocPrefixLen: tinyint('alloc_prefix_len', { unsigned: true }).notNull(),
    /** Standardpool der Adressfamilie. */
    isDefault: boolean('is_default').notNull().default(false),
    description: varchar('description', { length: 500 }),
    ...auditCols(),
  },
  (t) => [
    uniqueIndex('vpn_transfer_pools_name_uq').on(t.name),
    uniqueIndex('vpn_transfer_pools_prefix_uq').on(t.prefixId),
  ],
);

export const vpnTunnels = mysqlTable(
  'vpn_tunnels',
  {
    id: pk(),
    name: varchar('name', { length: 100 }).notNull(),
    type: mysqlEnum('type', VPN_TUNNEL_TYPES).notNull(),
    siteAId: ref('site_a_id')
      .notNull()
      .references(() => sites.id),
    siteBId: ref('site_b_id')
      .notNull()
      .references(() => sites.id),
    status: mysqlEnum('status', VPN_TUNNEL_STATUSES).notNull().default('planned'),
    transferPoolId: ref('transfer_pool_id').references(() => vpnTransferPools.id),
    transferPrefixId: ref('transfer_prefix_id').references(() => prefixes.id),
    routing: mysqlEnum('routing', VPN_ROUTING_MODES).notNull().default('static'),
    /** Tunnel leitet Verkehr weiter – Kante im Graphen der transitiven Überschneidungsprüfung. */
    transit: boolean('transit').notNull().default(false),
    mtu: smallint('mtu', { unsigned: true }),
    /** Freitext „PSK liegt in …“ – nie das Secret selbst. */
    secretLocation: varchar('secret_location', { length: 255 }),
    notes: text('notes'),
    version: versionCol(),
    ...auditCols(),
  },
  (t) => [
    uniqueIndex('vpn_tunnels_name_uq').on(t.name),
    index('vpn_tunnels_site_a_idx').on(t.siteAId),
    index('vpn_tunnels_site_b_idx').on(t.siteBId),
    check('vpn_tunnels_sites_chk', sql`${t.siteAId} <> ${t.siteBId}`),
  ],
);

export const vpnEndpoints = mysqlTable(
  'vpn_endpoints',
  {
    id: pk(),
    tunnelId: ref('tunnel_id')
      .notNull()
      .references(() => vpnTunnels.id, { onDelete: 'cascade' }),
    side: mysqlEnum('side', VPN_SIDES).notNull(),
    siteId: ref('site_id')
      .notNull()
      .references(() => sites.id),
    deviceName: varchar('device_name', { length: 100 }),
    gatewayId: ref('gateway_id').references(() => networkGateways.id, { onDelete: 'set null' }),
    /** FQDN oder IP. */
    publicEndpoint: varchar('public_endpoint', { length: 255 }),
    port: int('port', { unsigned: true }),
    tunnelIp: varchar('tunnel_ip', { length: 45 }),
    /** WireGuard-Public-Key. */
    publicKey: varchar('public_key', { length: 64 }),
    ikeId: varchar('ike_id', { length: 255 }),
    asn: int('asn', { unsigned: true }),
    keepalive: smallint('keepalive', { unsigned: true }),
    ...auditCols(),
  },
  (t) => [
    uniqueIndex('vpn_endpoints_side_uq').on(t.tunnelId, t.side),
    index('vpn_endpoints_site_idx').on(t.siteId),
    check('vpn_endpoints_port_chk', sql`${t.port} IS NULL OR ${t.port} BETWEEN 1 AND 65535`),
  ],
);

export const vpnRoutes = mysqlTable(
  'vpn_routes',
  {
    id: pk(),
    tunnelId: ref('tunnel_id')
      .notNull()
      .references(() => vpnTunnels.id, { onDelete: 'cascade' }),
    direction: mysqlEnum('direction', VPN_ROUTE_DIRECTIONS).notNull(),
    kind: mysqlEnum('kind', VPN_ROUTE_KINDS).notNull(),
    /** kind = 'site_prefix'. */
    prefixId: ref('prefix_id').references(() => prefixes.id, { onDelete: 'cascade' }),
    /** kind = 'custom': kanonisches CIDR plus Bereichsspalten für die Überschneidungsprüfung. */
    cidr: varchar('cidr', { length: 43 }),
    family: tinyint('family', { unsigned: true }).$type<4 | 6>(),
    start: binary16('ip_start'),
    end: binary16('ip_end'),
    metric: int('metric', { unsigned: true }),
    /** Überschneidung bewusst akzeptiert (NAT) – nur mit Begründung im Audit. */
    nat: boolean('nat').notNull().default(false),
    ...createdCols(),
  },
  (t) => [
    index('vpn_routes_tunnel_idx').on(t.tunnelId),
    index('vpn_routes_prefix_idx').on(t.prefixId),
    check(
      'vpn_routes_kind_chk',
      sql`(${t.kind} = 'site_prefix' AND ${t.prefixId} IS NOT NULL) OR (${t.kind} = 'custom' AND ${t.cidr} IS NOT NULL AND ${t.family} IS NOT NULL AND ${t.start} IS NOT NULL AND ${t.end} IS NOT NULL)`,
    ),
  ],
);
