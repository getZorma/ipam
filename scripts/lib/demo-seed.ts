/**
 * Demodaten für Entwicklung, Tests und Vorführungen – Aufruf über `pnpm db:seed:demo`
 * (scripts/seed-demo.ts) und aus den Integrationstests.
 *
 * Legt einen kleinen, aber vollständigen Bestand an: drei Standorte mit VLANs, IPv4- und
 * IPv6-Container, Netze mit mehreren Gateways (primary, VRRP-VIP, FHRP-Mitglieder),
 * DHCP-Bereichen und Adressen, zwei Kunden mit Netz- und Einzel-IP-Zuweisungen, einen
 * Transfernetz-Pool mit zwei VPN-Tunneln sowie je Rolle ein lokales Konto. Zugangsdaten und
 * Inhalt: docs/DEMO.md.
 *
 * - Idempotent: jedes Objekt wird über seinen natürlichen Schlüssel gesucht (Standort-Code,
 *   Kundennummer, CIDR, Adresse, E-Mail) und nur angelegt, wenn es fehlt. Ein zweiter Lauf
 *   ändert nichts; vorhandene Objekte werden nie überschrieben.
 * - Fachdaten entstehen ausschließlich über die Services (Rechteprüfung, Gateway-Schutz,
 *   Audit-Log wie im Betrieb). Nur die Demo-Konten werden direkt geschrieben, weil der
 *   reguläre Weg (Einladung per Mail) kein festes Passwort kennt.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { passwordService } from '@/server/auth/password-service';
import type { StaffActor } from '@/server/authz/types';
import type { CreateAddressStaffInput } from '@/server/contracts/addresses';
import type { Role } from '@/server/contracts/enums';
import {
  type GatewayInput,
  type NetworkSettingsInput,
  networkSettingsInputSchema,
} from '@/server/contracts/networks';
import type { PrefixStaffDto } from '@/server/contracts/prefixes';
import { getDb } from '@/server/db/client';
import { addressSpaces, auditLog, roleAssignments, users } from '@/server/db/schema';
import {
  addressService,
  assignmentService,
  customerService,
  networkService,
  prefixService,
  siteService,
  vlanService,
  vpnService,
} from '@/server/services';

// --- Konten -----------------------------------------------------------------------------

/**
 * Gemeinsames Passwort aller Demo-Konten (überschreibbar mit `DEMO_PASSWORD`). Erfüllt die
 * Passwortregeln für jedes Demo-Konto (Länge, Sperrliste, kein Bestandteil von Name oder
 * E-Mail-Adresse) – der Integrationstest prüft das.
 */
export const DEMO_PASSWORD_DEFAULT = 'Zorma-IPAM-2026!';

interface DemoUser {
  email: string;
  displayName: string;
  role: Role;
  /** Standort-Code (Betreiber mit Standort-Scope) bzw. Kundennummer (Kundenkonto). */
  site?: string;
  customer?: string;
}

const NORDWIND = 'K10001';
const ALPENBLICK = 'K10002';

export const DEMO_USERS: readonly DemoUser[] = [
  { email: 'superadmin@demo.example.test', displayName: 'Demo Superadmin', role: 'superadmin' },
  { email: 'netadmin@demo.example.test', displayName: 'Nina Netzadmin', role: 'netadmin' },
  {
    email: 'netadmin.fra@demo.example.test',
    displayName: 'Frank Frankfurt',
    role: 'netadmin',
    site: 'FRA1',
  },
  { email: 'operator@demo.example.test', displayName: 'Olga Operator', role: 'operator' },
  { email: 'readonly@demo.example.test', displayName: 'Rolf Readonly', role: 'readonly' },
  {
    email: 'admin@nordwind.example.test',
    displayName: 'Nora Nordwind',
    role: 'customer_admin',
    customer: NORDWIND,
  },
  {
    email: 'user@nordwind.example.test',
    displayName: 'Nils Nordwind',
    role: 'customer_user',
    customer: NORDWIND,
  },
  {
    email: 'admin@alpenblick.example.test',
    displayName: 'Anna Alpenblick',
    role: 'customer_admin',
    customer: ALPENBLICK,
  },
  {
    email: 'leser@alpenblick.example.test',
    displayName: 'Lars Alpenblick',
    role: 'readonly',
    customer: ALPENBLICK,
  },
];

let log: (message: string) => void = () => {};
let created = 0;
const made = (what: string) => {
  created += 1;
  log(`+ ${what}`);
};

async function findUserId(email: string): Promise<number | null> {
  const [row] = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, email), isNull(users.deletedAt)))
    .limit(1);
  return row?.id ?? null;
}

/** Konto mit festem Passwort und genau einer Rolle; vorhandene Konten bleiben unverändert. */
async function ensureUser(
  user: DemoUser,
  passwordHash: string,
  scope: { siteId?: number; customerId?: number },
): Promise<number> {
  const existing = await findUserId(user.email);
  if (existing) return existing;
  const now = new Date();
  const id = await getDb().transaction(async (tx) => {
    const [row] = await tx
      .insert(users)
      .values({
        type: scope.customerId ? 'customer' : 'staff',
        customerId: scope.customerId ?? null,
        email: user.email,
        displayName: user.displayName,
        locale: 'de',
        status: 'active',
        passwordHash,
        passwordChangedAt: now,
        mustChangePassword: false,
      })
      .$returningId();
    const userId = row!.id;
    await tx.insert(roleAssignments).values({
      userId,
      role: user.role,
      scopeType: scope.siteId ? 'site' : scope.customerId ? 'customer' : 'global',
      siteId: scope.siteId ?? null,
      customerId: scope.customerId ?? null,
      source: 'manual',
    });
    await tx.insert(auditLog).values({
      actorUserId: null,
      actorLabel: 'System: Demodaten',
      actorType: 'system',
      authMethod: 'system',
      action: 'user.create',
      entityType: 'user',
      entityId: userId,
      entityLabel: user.email,
      customerId: scope.customerId ?? null,
      siteId: scope.siteId ?? null,
      diff: { via: 'seed-demo', role: user.role },
    });
    return userId;
  });
  made(`Konto ${user.email} (${user.role})`);
  return id;
}

// --- Fachdaten über die Services --------------------------------------------------------

function seedActor(userId: number): StaffActor {
  return {
    type: 'staff',
    customerId: null,
    userId,
    displayName: 'Demo Superadmin',
    grants: [{ role: 'superadmin', scope: { type: 'global' }, source: 'manual' }],
    authMethod: 'password',
    mfa: false,
    // Gateways verlangen eine frische Anmeldung (Gesamtplan §3) – der Seed gilt als soeben angemeldet.
    reauthAt: new Date(),
    tokenScopes: null,
    readOnlyToken: false,
    requestId: 'seed-demo',
    ip: null,
  };
}

const REASON = 'Demodaten (pnpm db:seed:demo)';

interface NetworkSpec {
  cidr: string;
  name: string;
  description?: string;
  site?: string;
  status?: 'active' | 'reserved' | 'deprecated';
  internalNote?: string;
  vlan?: number;
  dnsDomain?: string;
  dnsServers?: string[];
  dhcpMode?: 'none' | 'server' | 'relay';
  dhcpNote?: string;
  dhcpRanges?: Array<{ start: string; end: string; description?: string }>;
  gateways?: Array<Partial<GatewayInput> & Pick<GatewayInput, 'address' | 'role'>>;
  /** Kundennummer: das ganze Netz wird dem Kunden zugewiesen. */
  customer?: string;
  addresses?: Array<CreateAddressStaffInput & { customer?: string }>;
}

/** primary + VRRP-VIP mit zwei Mitgliedern – das übliche redundante Paar. */
const vrrpPair = (
  base: string,
  site: string,
  group: number,
): NonNullable<NetworkSpec['gateways']> => [
  { address: `${base}1`, role: 'vrrp_vip', groupNo: group, isDefaultRoute: true },
  {
    address: `${base}2`,
    role: 'fhrp_member',
    groupNo: group,
    priority: 110,
    device: `${site}-core-1`,
  },
  {
    address: `${base}3`,
    role: 'fhrp_member',
    groupNo: group,
    priority: 100,
    device: `${site}-core-2`,
  },
];

const SITES = [
  {
    code: 'FRA1',
    name: 'Frankfurt 1',
    street: 'Hanauer Landstraße 300',
    zip: '60314',
    city: 'Frankfurt am Main',
    country: 'DE',
    description: 'Hauptrechenzentrum',
  },
  {
    code: 'BER1',
    name: 'Berlin 1',
    street: 'Nonnendammallee 15',
    zip: '13599',
    city: 'Berlin',
    country: 'DE',
    description: 'Zweitstandort',
  },
  {
    code: 'MUC1',
    name: 'München 1',
    street: 'Landsberger Straße 155',
    zip: '80687',
    city: 'München',
    country: 'DE',
    description: 'Büro und Edge-Standort',
  },
] as const;

const VLANS: Record<string, Array<{ vid: number; name: string; description?: string }>> = {
  FRA1: [
    { vid: 10, name: 'Management', description: 'Out-of-Band und Switch-Management' },
    { vid: 100, name: 'Shared Hosting' },
    { vid: 110, name: 'Kunde Nordwind' },
    { vid: 200, name: 'DMZ' },
    { vid: 300, name: 'Clients', description: 'Arbeitsplätze, DHCP' },
  ],
  BER1: [
    { vid: 10, name: 'Management' },
    { vid: 120, name: 'Kunde Alpenblick' },
  ],
  MUC1: [
    { vid: 10, name: 'Management' },
    { vid: 20, name: 'Büro' },
  ],
};

const CUSTOMERS = [
  {
    customerNo: NORDWIND,
    name: 'Nordwind Logistik GmbH',
    contactEmail: 'it@nordwind.example.test',
    internalNote: 'Vertrag 2026-0417, Ansprechpartner Vertrieb: M. Berger',
  },
  {
    customerNo: ALPENBLICK,
    name: 'Alpenblick Hosting AG',
    contactEmail: 'noc@alpenblick.example.test',
    internalNote: 'Reseller-Konditionen, Abrechnung quartalsweise',
  },
] as const;

/** Reihenfolge = Anlagereihenfolge (Eltern vor Kindern). */
const CONTAINERS: Array<{ cidr: string; name: string; site?: string; description?: string }> = [
  { cidr: '10.0.0.0/8', name: 'RFC 1918 – privat', description: 'Interner Adressraum' },
  { cidr: '10.10.0.0/16', name: 'Frankfurt 1', site: 'FRA1' },
  { cidr: '10.20.0.0/16', name: 'Berlin 1', site: 'BER1' },
  { cidr: '10.30.0.0/16', name: 'München 1', site: 'MUC1' },
  { cidr: '198.51.100.0/24', name: 'Öffentlich IPv4', description: 'Provider-Zuteilung (Doku)' },
  { cidr: '2001:db8::/32', name: 'IPv6 Provider-Block' },
  { cidr: '2001:db8:10::/48', name: 'Frankfurt 1 (IPv6)', site: 'FRA1' },
  { cidr: '2001:db8:20::/48', name: 'Berlin 1 (IPv6)', site: 'BER1' },
];

const DNS4 = ['10.10.0.53', '10.20.0.53'];

const NETWORKS: NetworkSpec[] = [
  // --- Frankfurt -------------------------------------------------------------------------
  {
    cidr: '10.10.0.0/24',
    name: 'FRA1 Management',
    site: 'FRA1',
    vlan: 10,
    dnsDomain: 'mgmt.fra1.example.test',
    dnsServers: DNS4,
    gateways: vrrpPair('10.10.0.', 'fra1', 10),
    addresses: [
      { address: '10.10.0.10', status: 'assigned', hostname: 'fra1-sw-01', staffLocked: true },
      { address: '10.10.0.11', status: 'assigned', hostname: 'fra1-sw-02', staffLocked: true },
      {
        address: '10.10.0.53',
        status: 'assigned',
        hostname: 'ns1.fra1.example.test',
        description: 'Resolver',
      },
      { address: '10.10.0.60', status: 'reserved', description: 'Reserviert für Monitoring' },
    ],
  },
  {
    cidr: '10.10.10.0/24',
    name: 'Nordwind – Server',
    description: 'Dediziertes Kundennetz',
    site: 'FRA1',
    vlan: 110,
    dnsDomain: 'nordwind.example.test',
    dnsServers: DNS4,
    dhcpMode: 'server',
    dhcpRanges: [{ start: '10.10.10.100', end: '10.10.10.149', description: 'Testsysteme' }],
    gateways: [
      {
        address: '10.10.10.1',
        role: 'primary',
        device: 'fra1-core-1',
        isDefaultRoute: true,
        note: 'Standard-Gateway',
      },
      { address: '10.10.10.254', role: 'vrrp_vip', groupNo: 110, note: 'Backup-Pfad über BER1' },
      { address: '10.10.10.252', role: 'fhrp_member', groupNo: 110, priority: 120 },
      { address: '10.10.10.253', role: 'fhrp_member', groupNo: 110, priority: 100 },
    ],
    internalNote: 'Übergabe an den Kunden am 2026-11-02',
    customer: NORDWIND,
    addresses: [
      { address: '10.10.10.10', status: 'assigned', hostname: 'web01.nordwind.example.test' },
      { address: '10.10.10.11', status: 'assigned', hostname: 'web02.nordwind.example.test' },
      {
        address: '10.10.10.20',
        status: 'assigned',
        hostname: 'db01.nordwind.example.test',
        mac: '52:54:00:10:10:20',
        description: 'PostgreSQL primär',
      },
      { address: '10.10.10.21', status: 'reserved', description: 'Reserviert für db02' },
      {
        address: '10.10.10.30',
        status: 'assigned',
        hostname: 'fw-nordwind',
        staffLocked: true,
        description: 'Vom Betrieb verwaltete Firewall',
        internalNote: 'Wartungsfenster nur sonntags',
      },
      {
        address: '10.10.10.120',
        status: 'dhcp',
        hostname: 'test-vm-17',
        mac: '52:54:00:10:10:78',
        description: 'Lease aus dem DHCP-Bereich',
      },
    ],
  },
  {
    cidr: '10.10.20.0/24',
    name: 'Shared Hosting',
    description: 'Geteiltes Netz – Kunden erhalten Einzel-IPs',
    site: 'FRA1',
    vlan: 100,
    dnsDomain: 'hosting.example.test',
    dnsServers: DNS4,
    gateways: vrrpPair('10.10.20.', 'fra1', 100),
    addresses: [
      {
        address: '10.10.20.10',
        status: 'assigned',
        hostname: 'shop.nordwind.example.test',
        customer: NORDWIND,
      },
      {
        address: '10.10.20.11',
        status: 'assigned',
        hostname: 'api.nordwind.example.test',
        customer: NORDWIND,
      },
      {
        address: '10.10.20.20',
        status: 'assigned',
        hostname: 'www.alpenblick.example.test',
        customer: ALPENBLICK,
      },
      { address: '10.10.20.21', status: 'reserved', customer: ALPENBLICK },
      {
        address: '10.10.20.30',
        status: 'assigned',
        hostname: 'lb01.hosting.example.test',
        staffLocked: true,
        internalNote: 'Load Balancer des Betreibers',
      },
    ],
  },
  {
    cidr: '10.10.30.0/24',
    name: 'FRA1 Clients',
    site: 'FRA1',
    vlan: 300,
    dnsDomain: 'clients.fra1.example.test',
    dnsServers: DNS4,
    dhcpMode: 'server',
    dhcpNote: 'Kea auf fra1-dhcp-01',
    dhcpRanges: [
      { start: '10.10.30.50', end: '10.10.30.199', description: 'Arbeitsplätze' },
      { start: '10.10.30.200', end: '10.10.30.239', description: 'Gäste' },
    ],
    gateways: [
      { address: '10.10.30.1', role: 'primary', device: 'fra1-core-1', isDefaultRoute: true },
    ],
    addresses: [
      { address: '10.10.30.10', status: 'assigned', hostname: 'drucker-eg' },
      { address: '10.10.30.11', status: 'assigned', hostname: 'drucker-og' },
      { address: '10.10.30.60', status: 'dhcp', hostname: 'nb-0421' },
    ],
  },
  {
    cidr: '10.10.40.0/23',
    name: 'FRA1 DMZ',
    site: 'FRA1',
    vlan: 200,
    dnsServers: DNS4,
    gateways: [
      { address: '10.10.40.1', role: 'primary', device: 'fra1-fw-1', isDefaultRoute: true },
      { address: '10.10.40.2', role: 'secondary', device: 'fra1-fw-2' },
    ],
    addresses: [
      { address: '10.10.40.10', status: 'assigned', hostname: 'mx1.example.test' },
      { address: '10.10.41.10', status: 'assigned', hostname: 'vpn-gw.fra1.example.test' },
    ],
  },
  {
    cidr: '10.10.99.0/24',
    name: 'FRA1 Altnetz',
    description: 'Wird abgelöst – keine neuen Adressen',
    site: 'FRA1',
    status: 'deprecated',
  },
  // --- Berlin ----------------------------------------------------------------------------
  {
    cidr: '10.20.0.0/24',
    name: 'BER1 Management',
    site: 'BER1',
    vlan: 10,
    dnsDomain: 'mgmt.ber1.example.test',
    dnsServers: DNS4,
    gateways: vrrpPair('10.20.0.', 'ber1', 10),
    addresses: [
      { address: '10.20.0.10', status: 'assigned', hostname: 'ber1-sw-01', staffLocked: true },
      { address: '10.20.0.53', status: 'assigned', hostname: 'ns2.ber1.example.test' },
    ],
  },
  {
    cidr: '10.20.10.0/24',
    name: 'Alpenblick – Plattform',
    site: 'BER1',
    vlan: 120,
    dnsDomain: 'alpenblick.example.test',
    dnsServers: DNS4,
    gateways: [
      { address: '10.20.10.1', role: 'vrrp_vip', groupNo: 120, isDefaultRoute: true },
      { address: '10.20.10.2', role: 'fhrp_member', groupNo: 120, priority: 110 },
      { address: '10.20.10.3', role: 'fhrp_member', groupNo: 120, priority: 100 },
    ],
    customer: ALPENBLICK,
    addresses: [
      { address: '10.20.10.10', status: 'assigned', hostname: 'k8s-cp-1.alpenblick.example.test' },
      { address: '10.20.10.11', status: 'assigned', hostname: 'k8s-cp-2.alpenblick.example.test' },
      { address: '10.20.10.12', status: 'assigned', hostname: 'k8s-cp-3.alpenblick.example.test' },
      { address: '10.20.10.50', status: 'reserved', description: 'Ingress VIP (geplant)' },
    ],
  },
  {
    cidr: '10.20.20.0/24',
    name: 'BER1 Reserve',
    description: 'Für die Erweiterung 2027 vorgemerkt',
    site: 'BER1',
    status: 'reserved',
  },
  // --- München ---------------------------------------------------------------------------
  {
    cidr: '10.30.0.0/24',
    name: 'MUC1 Management',
    site: 'MUC1',
    vlan: 10,
    dnsServers: DNS4,
    gateways: [
      { address: '10.30.0.1', role: 'primary', device: 'muc1-rt-1', isDefaultRoute: true },
    ],
    addresses: [{ address: '10.30.0.10', status: 'assigned', hostname: 'muc1-sw-01' }],
  },
  {
    cidr: '10.30.20.0/24',
    name: 'MUC1 Büro',
    site: 'MUC1',
    vlan: 20,
    dnsServers: DNS4,
    dhcpMode: 'relay',
    dhcpNote: 'Relay nach 10.10.30.5 (fra1-dhcp-01)',
    dhcpRanges: [{ start: '10.30.20.50', end: '10.30.20.200' }],
    gateways: [
      { address: '10.30.20.1', role: 'primary', device: 'muc1-rt-1', isDefaultRoute: true },
    ],
    addresses: [{ address: '10.30.20.10', status: 'assigned', hostname: 'drucker-muc' }],
  },
  // --- Öffentlich ------------------------------------------------------------------------
  {
    cidr: '198.51.100.0/28',
    name: 'Nordwind – öffentlich',
    site: 'FRA1',
    gateways: [
      { address: '198.51.100.1', role: 'primary', device: 'fra1-edge-1', isDefaultRoute: true },
    ],
    customer: NORDWIND,
    addresses: [
      { address: '198.51.100.2', status: 'assigned', hostname: 'www.nordwind.example.test' },
      { address: '198.51.100.3', status: 'assigned', hostname: 'mail.nordwind.example.test' },
    ],
  },
  {
    cidr: '198.51.100.64/26',
    name: 'Öffentlich – Einzel-IPs',
    description: 'Geteiltes öffentliches Netz',
    site: 'FRA1',
    gateways: [
      { address: '198.51.100.65', role: 'primary', device: 'fra1-edge-1', isDefaultRoute: true },
    ],
    addresses: [
      {
        address: '198.51.100.70',
        status: 'assigned',
        hostname: 'cdn.alpenblick.example.test',
        customer: ALPENBLICK,
      },
      { address: '198.51.100.71', status: 'reserved', description: 'Reserve Betreiber' },
    ],
  },
  // --- IPv6 ------------------------------------------------------------------------------
  {
    cidr: '2001:db8:10:10::/64',
    name: 'Nordwind – Server (IPv6)',
    site: 'FRA1',
    vlan: 110,
    dnsDomain: 'nordwind.example.test',
    dnsServers: ['2001:db8:10::53'],
    gateways: [
      {
        address: '2001:db8:10:10::1',
        role: 'primary',
        device: 'fra1-core-1',
        isDefaultRoute: true,
      },
      { address: '2001:db8:10:10::fe', role: 'vrrp_vip', groupNo: 110 },
      { address: '2001:db8:10:10::fc', role: 'fhrp_member', groupNo: 110, priority: 120 },
    ],
    customer: NORDWIND,
    addresses: [
      {
        address: '2001:db8:10:10::10',
        status: 'assigned',
        hostname: 'web01.nordwind.example.test',
      },
      {
        address: '2001:db8:10:10::11',
        status: 'assigned',
        hostname: 'web02.nordwind.example.test',
      },
    ],
  },
  {
    cidr: '2001:db8:10:20::/64',
    name: 'Shared Hosting (IPv6)',
    site: 'FRA1',
    vlan: 100,
    dnsServers: ['2001:db8:10::53'],
    gateways: [{ address: '2001:db8:10:20::1', role: 'primary', isDefaultRoute: true }],
    addresses: [
      {
        address: '2001:db8:10:20::10',
        status: 'assigned',
        hostname: 'shop.nordwind.example.test',
        customer: NORDWIND,
      },
      {
        address: '2001:db8:10:20::20',
        status: 'assigned',
        hostname: 'www.alpenblick.example.test',
        customer: ALPENBLICK,
      },
    ],
  },
  {
    cidr: '2001:db8:20:10::/64',
    name: 'Alpenblick – Plattform (IPv6)',
    site: 'BER1',
    vlan: 120,
    gateways: [{ address: '2001:db8:20:10::1', role: 'primary', isDefaultRoute: true }],
    customer: ALPENBLICK,
    addresses: [
      {
        address: '2001:db8:20:10::10',
        status: 'assigned',
        hostname: 'k8s-cp-1.alpenblick.example.test',
      },
    ],
  },
];

const VPN_POOL = { name: 'Transfernetze IPv4', cidr: '10.255.0.0/24', allocPrefixLen: 30 };

async function allPrefixes(actor: StaffActor): Promise<Map<string, PrefixStaffDto>> {
  const map = new Map<string, PrefixStaffDto>();
  let cursor: string | undefined;
  do {
    const page = await prefixService.list(actor, { limit: 500, cursor });
    for (const prefix of page.items) map.set(prefix.cidr, prefix);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return map;
}

async function seedData(actor: StaffActor): Promise<void> {
  // Standorte
  const siteIds = new Map((await siteService.listAll(actor)).map((s) => [s.code, s.id]));
  for (const site of SITES) {
    if (siteIds.has(site.code)) continue;
    siteIds.set(site.code, (await siteService.create(actor, site)).id);
    made(`Standort ${site.code}`);
  }
  const siteId = (code: string | undefined) => {
    if (!code) return null;
    const id = siteIds.get(code);
    if (!id) throw new Error(`Standort ${code} fehlt`);
    return id;
  };

  // VLANs
  const vlanIds = new Map<string, number>();
  for (const [code, vlans] of Object.entries(VLANS)) {
    const existing = await vlanService.listForSite(actor, siteId(code)!);
    for (const vlan of existing) vlanIds.set(`${code}/${vlan.vid}`, vlan.id);
    for (const vlan of vlans) {
      if (vlanIds.has(`${code}/${vlan.vid}`)) continue;
      const dto = await vlanService.create(actor, { siteId: siteId(code)!, ...vlan });
      vlanIds.set(`${code}/${vlan.vid}`, dto.id);
      made(`VLAN ${code}/${vlan.vid} ${vlan.name}`);
    }
  }

  // Kunden
  const customerIds = new Map<string, number>();
  for (const customer of CUSTOMERS) {
    const found = (
      await customerService.list(actor, { q: customer.customerNo, limit: 50 })
    ).items.find((c) => c.customerNo === customer.customerNo);
    if (found) {
      customerIds.set(customer.customerNo, found.id);
      continue;
    }
    const dto = await customerService.create(actor, {
      ...customer,
      status: 'active',
      require2fa: false,
    });
    customerIds.set(customer.customerNo, dto.id);
    made(`Kunde ${customer.customerNo} ${customer.name}`);
  }

  // Container
  const prefixes = await allPrefixes(actor);
  for (const container of CONTAINERS) {
    if (prefixes.has(container.cidr)) continue;
    const dto = await prefixService.createContainer(actor, {
      cidr: container.cidr,
      name: container.name,
      description: container.description,
      siteId: siteId(container.site),
      status: 'active',
    });
    prefixes.set(dto.cidr, dto);
    made(`Container ${dto.cidr}`);
  }

  // Netze mit Einstellungen, Gateways, Adressen und Zuweisungen
  for (const spec of NETWORKS) {
    let prefix = prefixes.get(spec.cidr);
    if (!prefix) {
      const settings: NetworkSettingsInput = networkSettingsInputSchema.parse({
        vlanId: spec.vlan ? (vlanIds.get(`${spec.site}/${spec.vlan}`) ?? null) : null,
        dnsDomain: spec.dnsDomain ?? null,
        dnsServers: spec.dnsServers ?? [],
        dhcpMode: spec.dhcpMode ?? 'none',
        dhcpNote: spec.dhcpNote ?? null,
        dhcpRanges: spec.dhcpRanges ?? [],
        gateways: spec.gateways ?? [],
      });
      const network = await networkService.createNetwork(actor, {
        cidr: spec.cidr,
        name: spec.name,
        description: spec.description ?? null,
        siteId: siteId(spec.site),
        status: spec.status ?? 'active',
        internalNote: spec.internalNote ?? null,
        role: 'standard',
        settings,
        reason: settings.gateways.length > 0 ? REASON : undefined,
      });
      prefix = network.prefix;
      prefixes.set(prefix.cidr, prefix);
      made(`Netz ${prefix.cidr} ${spec.name} (${settings.gateways.length} Gateways)`);
    }

    if (spec.customer && !prefix.customer) {
      await assignmentService.assignPrefix(actor, prefix.id, {
        customerId: customerIds.get(spec.customer)!,
        note: REASON,
      });
      made(`Zuweisung ${prefix.cidr} → ${spec.customer}`);
    }

    if (spec.addresses?.length) {
      const existing = new Map(
        (await addressService.listInNetwork(actor, prefix.id, { limit: 500 })).items.map((a) => [
          a.address,
          a,
        ]),
      );
      for (const { customer, ...input } of spec.addresses) {
        let address = existing.get(input.address);
        if (!address) {
          address = await addressService.create(actor, prefix.id, input);
          made(`Adresse ${address.address}`);
        }
        if (customer && !address.customer) {
          await assignmentService.assignAddress(actor, address.id, {
            customerId: customerIds.get(customer)!,
            note: REASON,
          });
          made(`Zuweisung ${address.address} → ${customer}`);
        }
      }
    }
  }

  // VPN: Pool und zwei Tunnel mit automatisch vergebenem Transfernetz
  const pools = await vpnService.listPools(actor);
  if (!pools.some((p) => p.name === VPN_POOL.name)) {
    await vpnService.createPool(actor, {
      ...VPN_POOL,
      isDefault: true,
      description: 'Pool für Site-to-Site-Transfernetze (/30 je Tunnel)',
    });
    made(`VPN-Pool ${VPN_POOL.name} (${VPN_POOL.cidr})`);
  }

  const emptyEndpoint = {
    deviceName: null,
    gatewayId: null,
    publicEndpoint: null,
    port: null,
    tunnelIp: null,
    publicKey: null,
    ikeId: null,
    asn: null,
    keepalive: null,
  };
  const sitePrefix = (cidr: string) => {
    const prefix = prefixes.get(cidr);
    if (!prefix) throw new Error(`Prefix ${cidr} fehlt`);
    return prefix.id;
  };
  const tunnels = [
    {
      name: 'FRA1–BER1 Backbone',
      type: 'wireguard' as const,
      status: 'active' as const,
      routing: 'static' as const,
      mtu: 1420,
      secretLocation: 'Vault: netz/vpn/fra1-ber1',
      notes: 'Primäre Kopplung der Rechenzentren.',
      siteAId: siteId('FRA1')!,
      siteBId: siteId('BER1')!,
      endpoints: {
        a: {
          ...emptyEndpoint,
          deviceName: 'fra1-edge-1',
          publicEndpoint: 'vpn.fra1.example.test',
          port: 51820,
          publicKey: 'kQ3m0b1vZ0p7y8Jx2nT5cR9uL4wE6aH1sD3fG7jK8l0=',
          keepalive: 25,
        },
        b: {
          ...emptyEndpoint,
          deviceName: 'ber1-edge-1',
          publicEndpoint: 'vpn.ber1.example.test',
          port: 51820,
          publicKey: 'Zx8cV7bN6mQ5wE4rT3yU2iO1pA9sD8fG7hJ6kL5zX4c=',
          keepalive: 25,
        },
      },
      routes: [
        {
          direction: 'a_to_b' as const,
          kind: 'site_prefix' as const,
          prefixId: sitePrefix('10.10.0.0/16'),
        },
        {
          direction: 'b_to_a' as const,
          kind: 'site_prefix' as const,
          prefixId: sitePrefix('10.20.0.0/16'),
        },
      ],
    },
    {
      name: 'FRA1–MUC1 Büroanbindung',
      type: 'ipsec_ikev2' as const,
      status: 'planned' as const,
      routing: 'static' as const,
      mtu: 1400,
      secretLocation: 'Vault: netz/vpn/fra1-muc1',
      notes: 'Inbetriebnahme geplant für Q1/2027.',
      siteAId: siteId('FRA1')!,
      siteBId: siteId('MUC1')!,
      endpoints: {
        a: {
          ...emptyEndpoint,
          deviceName: 'fra1-fw-1',
          publicEndpoint: '198.51.100.1',
          ikeId: 'fra1.example.test',
        },
        b: {
          ...emptyEndpoint,
          deviceName: 'muc1-rt-1',
          publicEndpoint: 'muc1.example.test',
          ikeId: 'muc1.example.test',
        },
      },
      routes: [
        {
          direction: 'a_to_b' as const,
          kind: 'site_prefix' as const,
          prefixId: sitePrefix('10.10.0.0/16'),
        },
        {
          direction: 'b_to_a' as const,
          kind: 'site_prefix' as const,
          prefixId: sitePrefix('10.30.0.0/16'),
        },
      ],
    },
  ];
  for (const tunnel of tunnels) {
    const found = (await vpnService.listTunnels(actor, { q: tunnel.name, limit: 50 })).items.some(
      (t) => t.name === tunnel.name,
    );
    if (found) continue;
    const dto = await vpnService.createTunnel(actor, {
      ...tunnel,
      transit: false,
      routes: tunnel.routes.map((route) => ({ ...route, cidr: null, metric: null })),
      transferNetwork: { mode: 'auto', family: 4 },
    });
    made(`VPN-Tunnel ${dto.name} (Transfernetz ${dto.transferPrefix?.cidr ?? '–'})`);
  }
}

export interface DemoSeedOptions {
  /** Passwort aller Demo-Konten; Standard {@link DEMO_PASSWORD_DEFAULT}. */
  password?: string;
  log?: (message: string) => void;
}

/** Legt fehlende Demodaten an und liefert die Anzahl neu angelegter Objekte (0 = nichts zu tun). */
export async function seedDemo(options: DemoSeedOptions = {}): Promise<number> {
  log = options.log ?? (() => {});
  created = 0;
  const spaces = await getDb().select({ family: addressSpaces.family }).from(addressSpaces);
  if (spaces.length < 2) {
    throw new Error(
      'Adressräume fehlen – zuerst `pnpm db:migrate` (bzw. `pnpm db:seed`) ausführen.',
    );
  }

  const passwordHash = await passwordService.hash(options.password || DEMO_PASSWORD_DEFAULT);

  // Der Superadmin zuerst: Er ist der Akteur aller folgenden Service-Aufrufe.
  const superadmin = DEMO_USERS[0]!;
  const actor = seedActor(await ensureUser(superadmin, passwordHash, {}));
  await seedData(actor);

  const sites = new Map((await siteService.listAll(actor)).map((s) => [s.code, s.id]));
  const customers = new Map(
    (await customerService.list(actor, { limit: 500 })).items.map((c) => [c.customerNo, c.id]),
  );
  for (const user of DEMO_USERS.slice(1)) {
    const siteId = user.site ? sites.get(user.site) : undefined;
    const customerId = user.customer ? customers.get(user.customer) : undefined;
    if ((user.site && !siteId) || (user.customer && !customerId)) {
      throw new Error(`Scope für ${user.email} nicht gefunden`);
    }
    await ensureUser(user, passwordHash, { siteId, customerId });
  }
  return created;
}
