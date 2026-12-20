/**
 * Test-Factories für Daten – schreiben direkt per Drizzle in die Testdatenbank der Datei.
 * Nur für Tests; Produktivcode geht immer über die Services.
 *
 * Die Factories pflegen `parent_id` und `effective_customer_id` NICHT automatisch über die
 * Hierarchie (das ist Aufgabe von Prefix-/Assignment-Service): Eltern werden explizit über
 * `parentId` angegeben; `effectiveCustomerId` folgt `customerId`, wenn nicht gesetzt.
 */
import { sql } from 'drizzle-orm';
import { formatAddress, formatPrefix, parseAddress, parsePrefix } from '@/lib/ip';
import type {
  AddressStatus,
  GatewayRole,
  PrefixKind,
  PrefixRole,
  Role,
  RoleSource,
  UserType,
} from '@/server/contracts/enums';
import { ipToBuffer, prefixToBuffers } from '@/server/db/binary';
import { getDb } from '@/server/db/client';
import {
  customers,
  dhcpRanges,
  ipAddresses,
  networkDnsServers,
  networkGateways,
  networkSettings,
  prefixes,
  roleAssignments,
  sites,
  users,
  vlans,
} from '@/server/db/schema';

let counter = 0;
const next = () => ++counter;

async function insertId<T extends { id: number }>(rows: T[]): Promise<number> {
  const id = rows[0]?.id;
  if (!id) throw new Error('Factory: keine ID erhalten');
  return id;
}

// --- Stammdaten -------------------------------------------------------------------------

export async function createSite(
  overrides: Partial<typeof sites.$inferInsert> = {},
): Promise<typeof sites.$inferSelect> {
  const n = next();
  const id = await insertId(
    await getDb()
      .insert(sites)
      .values({ code: `S${n}`, name: `Standort ${n}`, ...overrides })
      .$returningId(),
  );
  return (
    await getDb()
      .select()
      .from(sites)
      .where(sql`${sites.id} = ${id}`)
  )[0]!;
}

export async function createVlan(
  siteId: number,
  overrides: Partial<typeof vlans.$inferInsert> = {},
): Promise<typeof vlans.$inferSelect> {
  const n = next();
  const id = await insertId(
    await getDb()
      .insert(vlans)
      .values({ siteId, vid: 100 + (n % 3900), name: `VLAN ${n}`, ...overrides })
      .$returningId(),
  );
  return (
    await getDb()
      .select()
      .from(vlans)
      .where(sql`${vlans.id} = ${id}`)
  )[0]!;
}

export async function createCustomer(
  overrides: Partial<typeof customers.$inferInsert> = {},
): Promise<typeof customers.$inferSelect> {
  const n = next();
  const id = await insertId(
    await getDb()
      .insert(customers)
      .values({ customerNo: `K${10_000 + n}`, name: `Kunde ${n}`, ...overrides })
      .$returningId(),
  );
  return (
    await getDb()
      .select()
      .from(customers)
      .where(sql`${customers.id} = ${id}`)
  )[0]!;
}

// --- Prefixe und Netze ------------------------------------------------------------------

export interface PrefixOptions {
  parentId?: number | null;
  siteId?: number | null;
  customerId?: number | null;
  /** Standard: `customerId`. */
  effectiveCustomerId?: number | null;
  name?: string | null;
  description?: string | null;
  role?: PrefixRole;
  status?: 'active' | 'reserved' | 'deprecated';
  internalNote?: string | null;
  deletedAt?: Date | null;
}

async function insertPrefix(cidr: string, kind: PrefixKind, options: PrefixOptions) {
  const prefix = parsePrefix(cidr);
  const id = await insertId(
    await getDb()
      .insert(prefixes)
      .values({
        family: prefix.family,
        ...prefixToBuffers(prefix),
        prefixLen: prefix.prefixLen,
        cidr: formatPrefix(prefix),
        kind,
        role: options.role ?? 'standard',
        parentId: options.parentId ?? null,
        siteId: options.siteId ?? null,
        name: options.name ?? null,
        description: options.description ?? null,
        status: options.status ?? 'active',
        customerId: options.customerId ?? null,
        effectiveCustomerId:
          options.effectiveCustomerId === undefined
            ? (options.customerId ?? null)
            : options.effectiveCustomerId,
        internalNote: options.internalNote ?? null,
        deletedAt: options.deletedAt ?? null,
      })
      .$returningId(),
  );
  return (
    await getDb()
      .select()
      .from(prefixes)
      .where(sql`${prefixes.id} = ${id}`)
  )[0]!;
}

export function createContainer(cidr: string, options: PrefixOptions = {}) {
  return insertPrefix(cidr, 'container', options);
}

export interface NetworkOptions extends PrefixOptions {
  vlanId?: number | null;
  dnsDomain?: string | null;
  dnsServers?: string[];
  dhcpMode?: 'none' | 'server' | 'relay';
}

/** Netz (kind = 'network') samt `network_settings`-Zeile. */
export async function createNetwork(cidr: string, options: NetworkOptions = {}) {
  const network = await insertPrefix(cidr, 'network', options);
  await getDb()
    .insert(networkSettings)
    .values({
      prefixId: network.id,
      vlanId: options.vlanId ?? null,
      dnsDomain: options.dnsDomain ?? null,
      dhcpMode: options.dhcpMode ?? 'none',
    });
  if (options.dnsServers?.length) {
    await getDb()
      .insert(networkDnsServers)
      .values(options.dnsServers.map((address, sort) => ({ prefixId: network.id, sort, address })));
  }
  return network;
}

export async function createDhcpRange(networkId: number, start: string, end: string) {
  const s = parseAddress(start);
  const e = parseAddress(end);
  const id = await insertId(
    await getDb()
      .insert(dhcpRanges)
      .values({
        prefixId: networkId,
        family: s.family,
        start: ipToBuffer(s.family, s.value),
        end: ipToBuffer(e.family, e.value),
        startText: formatAddress(s),
        endText: formatAddress(e),
      })
      .$returningId(),
  );
  return (
    await getDb()
      .select()
      .from(dhcpRanges)
      .where(sql`${dhcpRanges.id} = ${id}`)
  )[0]!;
}

// --- Adressen und Gateways --------------------------------------------------------------

export interface AddressOptions {
  status?: Exclude<AddressStatus, 'gateway'>;
  hostname?: string | null;
  description?: string | null;
  mac?: string | null;
  customerId?: number | null;
  staffLocked?: boolean;
  internalNote?: string | null;
}

/** Belegte Adresse (kein Gateway – dafür {@link createGateway}). */
export async function createAddress(networkId: number, ip: string, options: AddressOptions = {}) {
  const address = parseAddress(ip);
  const id = await insertId(
    await getDb()
      .insert(ipAddresses)
      .values({
        family: address.family,
        address: ipToBuffer(address.family, address.value),
        addressText: formatAddress(address),
        prefixId: networkId,
        status: options.status ?? 'assigned',
        hostname: options.hostname ?? null,
        description: options.description ?? null,
        mac: options.mac ?? null,
        customerId: options.customerId ?? null,
        staffLocked: options.staffLocked ?? false,
        internalNote: options.internalNote ?? null,
      })
      .$returningId(),
  );
  return (
    await getDb()
      .select()
      .from(ipAddresses)
      .where(sql`${ipAddresses.id} = ${id}`)
  )[0]!;
}

export interface GatewayOptions {
  role?: GatewayRole;
  groupNo?: number | null;
  priority?: number | null;
  device?: string | null;
  isDefaultRoute?: boolean;
  sort?: number;
}

/**
 * Gateway: Adresszeile mit status = 'gateway' plus `network_gateways`-Zeile. Öffnet dafür den
 * Trigger-Kontext `@ipam_network_edit` – außerhalb von Tests darf das nur der Netz-Service.
 */
export async function createGateway(networkId: number, ip: string, options: GatewayOptions = {}) {
  const address = parseAddress(ip);
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`SET @ipam_network_edit = 1`);
    try {
      const [addressRow] = await tx
        .insert(ipAddresses)
        .values({
          family: address.family,
          address: ipToBuffer(address.family, address.value),
          addressText: formatAddress(address),
          prefixId: networkId,
          status: 'gateway',
        })
        .$returningId();
      const [gatewayRow] = await tx
        .insert(networkGateways)
        .values({
          prefixId: networkId,
          ipAddressId: addressRow!.id,
          role: options.role ?? 'primary',
          groupNo: options.groupNo ?? null,
          priority: options.priority ?? null,
          device: options.device ?? null,
          isDefaultRoute: options.isDefaultRoute ?? true,
          sort: options.sort ?? 0,
        })
        .$returningId();
      return {
        gatewayId: gatewayRow!.id,
        addressId: addressRow!.id,
        address: formatAddress(address),
      };
    } finally {
      await tx.execute(sql`SET @ipam_network_edit = NULL`);
    }
  });
}

// --- Benutzer ---------------------------------------------------------------------------

export async function createUser(
  overrides: Partial<typeof users.$inferInsert> & { type?: UserType } = {},
): Promise<typeof users.$inferSelect> {
  const n = next();
  const type = overrides.type ?? (overrides.customerId ? 'customer' : 'staff');
  const id = await insertId(
    await getDb()
      .insert(users)
      .values({
        type,
        email: `user${n}@example.test`,
        displayName: `Benutzer ${n}`,
        status: 'active',
        ...overrides,
      })
      .$returningId(),
  );
  return (
    await getDb()
      .select()
      .from(users)
      .where(sql`${users.id} = ${id}`)
  )[0]!;
}

export async function assignRole(
  userId: number,
  role: Role,
  scope: { siteId?: number; customerId?: number } = {},
  source: RoleSource = 'manual',
): Promise<void> {
  await getDb()
    .insert(roleAssignments)
    .values({
      userId,
      role,
      scopeType: scope.siteId ? 'site' : scope.customerId ? 'customer' : 'global',
      siteId: scope.siteId ?? null,
      customerId: scope.customerId ?? null,
      source,
    });
}

// --- Fixture für Mandanten- und Matrixtests ---------------------------------------------

/**
 * Zwei Standorte, zwei Kunden, ein kleiner Baum:
 *
 *   10.0.0.0/8            Container, standortlos
 *   ├─ 10.1.0.0/16        Container, Standort A
 *   │  ├─ 10.1.1.0/24     Netz, Kunde A zugewiesen          (Gateway .1, Adresse .10)
 *   │  ├─ 10.1.2.0/24     Netz, Kunde B zugewiesen          (Gateway .1, Adresse .10)
 *   │  └─ 10.1.3.0/24     Netz, geteilt (kein Kunde)        (Gateway .1, .10 → Kunde A,
 *   │                                                         .20 → Kunde B, .30 intern)
 *   └─ 10.2.0.0/16        Container, Standort B
 *      └─ 10.2.1.0/24     Netz ohne Kunde
 *   2001:db8::/32         Container, standortlos
 *   └─ 2001:db8:1::/64    Netz, Kunde A zugewiesen, Standort A
 */
export async function createTenantFixture() {
  const siteA = await createSite({ code: 'FRA1', name: 'Frankfurt 1' });
  const siteB = await createSite({ code: 'BER1', name: 'Berlin 1' });
  const customerA = await createCustomer({ name: 'Kunde A' });
  const customerB = await createCustomer({ name: 'Kunde B' });
  const vlanA = await createVlan(siteA.id, { vid: 101, name: 'Kunden A' });

  const root4 = await createContainer('10.0.0.0/8', { name: 'RFC1918' });
  const siteAContainer = await createContainer('10.1.0.0/16', {
    parentId: root4.id,
    siteId: siteA.id,
  });
  const siteBContainer = await createContainer('10.2.0.0/16', {
    parentId: root4.id,
    siteId: siteB.id,
  });

  const netA = await createNetwork('10.1.1.0/24', {
    parentId: siteAContainer.id,
    siteId: siteA.id,
    customerId: customerA.id,
    vlanId: vlanA.id,
    name: 'Kunde A – Server',
    internalNote: 'intern: Vertrag 4711',
  });
  const netB = await createNetwork('10.1.2.0/24', {
    parentId: siteAContainer.id,
    siteId: siteA.id,
    customerId: customerB.id,
    name: 'Kunde B – Server',
  });
  const netShared = await createNetwork('10.1.3.0/24', {
    parentId: siteAContainer.id,
    siteId: siteA.id,
    name: 'Geteiltes Netz',
  });
  const netSiteB = await createNetwork('10.2.1.0/24', {
    parentId: siteBContainer.id,
    siteId: siteB.id,
    name: 'Berlin intern',
  });

  const root6 = await createContainer('2001:db8::/32', { name: 'Doku-Prefix' });
  const netA6 = await createNetwork('2001:db8:1::/64', {
    parentId: root6.id,
    siteId: siteA.id,
    customerId: customerA.id,
  });

  const gatewayA = await createGateway(netA.id, '10.1.1.1');
  const gatewayB = await createGateway(netB.id, '10.1.2.1');
  const gatewayShared = await createGateway(netShared.id, '10.1.3.1');

  const addressA = await createAddress(netA.id, '10.1.1.10', { hostname: 'web.kunde-a.test' });
  const addressB = await createAddress(netB.id, '10.1.2.10', { hostname: 'web.kunde-b.test' });
  const sharedA = await createAddress(netShared.id, '10.1.3.10', {
    customerId: customerA.id,
    hostname: 'fw.kunde-a.test',
  });
  const sharedB = await createAddress(netShared.id, '10.1.3.20', {
    customerId: customerB.id,
    hostname: 'fw.kunde-b.test',
  });
  const sharedInternal = await createAddress(netShared.id, '10.1.3.30', {
    hostname: 'provider-fw',
    staffLocked: true,
    internalNote: 'nur intern',
  });

  return {
    siteA,
    siteB,
    customerA,
    customerB,
    vlanA,
    root4,
    root6,
    siteAContainer,
    siteBContainer,
    netA,
    netB,
    netShared,
    netSiteB,
    netA6,
    gatewayA,
    gatewayB,
    gatewayShared,
    addressA,
    addressB,
    sharedA,
    sharedB,
    sharedInternal,
  };
}

export type TenantFixture = Awaited<ReturnType<typeof createTenantFixture>>;
