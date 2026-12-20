/**
 * Testwelt der Sicherheits-Suite: zwei Kunden mit eigenen Netzen, ein geteiltes Netz mit
 * Einzel-IPs beider Kunden, interne Netze und alle Rollen als echte Benutzer mit Session.
 *
 *   10.0.0.0/8                Container (intern)
 *   ├─ 10.10.1.0/24           Netz von Kunde A   Gateway .1, .10 web, .20 gesperrt (staff_locked)
 *   ├─ 10.66.2.0/24           Netz von Kunde B   Gateway .1, .10 web
 *   ├─ 10.77.3.0/24           geteiltes Netz     Gateway .1, .10 → A, .20 → B, .30 intern
 *   └─ 10.88.4.0/24           internes Netz am Standort B (kein Kunde)
 *   2001:db8::/32             Container
 *   ├─ 2001:db8:a::/64        Netz von Kunde A
 *   └─ 2001:db8:b::/64        Netz von Kunde B
 *
 * **Kanarienwerte:** Jeder Text, der nur Kunde B gehört, enthält `zzkanarieb`; jeder Text, den
 * nur Betreiber sehen dürfen (interne Notizen, Namen interner Objekte und Mitarbeiter), enthält
 * `zzintern`. Dazu kommen die Adressbereiche von B und der internen Netze. Taucht einer dieser
 * Werte in einer Antwort an Kunde A auf, ist das ein Leck – unabhängig vom Endpunkt.
 */
import { eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import {
  customers,
  ipAddresses,
  networkGateways,
  networkSettings,
  prefixes,
  roleAssignments,
  users,
} from '@/server/db/schema';
import {
  createAddress,
  createContainer,
  createCustomer,
  createDhcpRange,
  createGateway,
  createNetwork,
  createSite,
  createVlan,
} from '@tests/factories';
import { type Subject, createSubject } from './harness';

export const MARK_B = 'zzkanarieb';
export const MARK_INTERNAL = 'zzintern';

/** Zeichenketten, die in keiner Antwort an Kunde A vorkommen dürfen. */
export const FOREIGN_MARKERS: readonly string[] = [
  MARK_B,
  MARK_INTERNAL,
  '10.66.2.', // Netz von Kunde B
  '2001:db8:b:', // IPv6-Netz von Kunde B
  '10.77.3.20', // Einzel-IP von B im geteilten Netz
  '10.77.3.30', // interne Adresse im geteilten Netz
  '10.88.4.', // internes Netz
];

/** Fundstellen fremder Werte in einem Antworttext (leer = sauber). */
export function findLeaks(text: string, markers: readonly string[] = FOREIGN_MARKERS): string[] {
  const lower = text.toLowerCase();
  return markers.filter((marker) => lower.includes(marker.toLowerCase()));
}

export async function createWorld() {
  const siteA = await createSite({ code: 'FRA1', name: 'Frankfurt 1' });
  // An diesem Standort hat Kunde A nichts – schon der Name ist intern.
  const siteB = await createSite({ code: 'BER1', name: `Berlin ${MARK_INTERNAL}` });

  const customerA = await createCustomer({
    customerNo: 'K-ALPHA',
    name: 'Alpha GmbH',
    contactEmail: 'kontakt@alpha.example.test',
    internalNote: `${MARK_INTERNAL} Notiz zu Alpha`,
  });
  const customerB = await createCustomer({
    customerNo: `${MARK_B.toUpperCase()}-1`,
    name: `Beta ${MARK_B} AG`,
    contactEmail: `kontakt@${MARK_B}.example.test`,
    internalNote: `${MARK_INTERNAL} Notiz zu Beta`,
  });

  const vlanA = await createVlan(siteA.id, { vid: 101, name: 'Alpha Server' });
  const vlanB = await createVlan(siteA.id, { vid: 666, name: `${MARK_B} VLAN` });

  const root4 = await createContainer('10.0.0.0/8', { name: `RFC1918 ${MARK_INTERNAL}` });
  const root6 = await createContainer('2001:db8::/32', { name: `Doku-Prefix ${MARK_INTERNAL}` });

  const netA = await createNetwork('10.10.1.0/24', {
    parentId: root4.id,
    siteId: siteA.id,
    customerId: customerA.id,
    vlanId: vlanA.id,
    name: 'Alpha Server',
    description: 'Server von Alpha',
    dnsDomain: 'alpha.example.test',
    dnsServers: ['10.10.1.53'],
    internalNote: `${MARK_INTERNAL} netA`,
  });
  const netA6 = await createNetwork('2001:db8:a::/64', {
    parentId: root6.id,
    siteId: siteA.id,
    customerId: customerA.id,
    name: 'Alpha IPv6',
  });
  const netB = await createNetwork('10.66.2.0/24', {
    parentId: root4.id,
    siteId: siteA.id,
    customerId: customerB.id,
    vlanId: vlanB.id,
    name: `${MARK_B} Server`,
    description: `${MARK_B} Beschreibung`,
    dnsDomain: `${MARK_B}.example.test`,
    internalNote: `${MARK_INTERNAL} netB`,
  });
  const netB6 = await createNetwork('2001:db8:b::/64', {
    parentId: root6.id,
    siteId: siteA.id,
    customerId: customerB.id,
    name: `${MARK_B} IPv6`,
  });
  const netShared = await createNetwork('10.77.3.0/24', {
    parentId: root4.id,
    siteId: siteA.id,
    name: 'Geteiltes Netz',
    internalNote: `${MARK_INTERNAL} shared`,
  });
  const netInternal = await createNetwork('10.88.4.0/24', {
    parentId: root4.id,
    siteId: siteB.id,
    name: `${MARK_INTERNAL} Management`,
  });

  const gatewayA = await createGateway(netA.id, '10.10.1.1');
  const gatewayAVrrp = await createGateway(netA.id, '10.10.1.2', {
    role: 'vrrp_vip',
    groupNo: 10,
    priority: 100,
    isDefaultRoute: false,
    sort: 1,
  });
  const gatewayB = await createGateway(netB.id, '10.66.2.1');
  const gatewayShared = await createGateway(netShared.id, '10.77.3.1');
  const gatewayInternal = await createGateway(netInternal.id, '10.88.4.1');

  const dhcpA = await createDhcpRange(netA.id, '10.10.1.100', '10.10.1.150');

  const addressA = await createAddress(netA.id, '10.10.1.10', {
    hostname: 'web.alpha.example.test',
    description: 'Webserver Alpha',
    internalNote: `${MARK_INTERNAL} addrA`,
  });
  const lockedA = await createAddress(netA.id, '10.10.1.20', {
    hostname: 'core.alpha.example.test',
    staffLocked: true,
  });
  const addressB = await createAddress(netB.id, '10.66.2.10', {
    hostname: `web.${MARK_B}.example.test`,
    description: `${MARK_B} Webserver`,
    internalNote: `${MARK_INTERNAL} addrB`,
  });
  const sharedA = await createAddress(netShared.id, '10.77.3.10', {
    customerId: customerA.id,
    hostname: 'fw.alpha.example.test',
  });
  const sharedB = await createAddress(netShared.id, '10.77.3.20', {
    customerId: customerB.id,
    hostname: `fw.${MARK_B}.example.test`,
  });
  const sharedInternal = await createAddress(netShared.id, '10.77.3.30', {
    hostname: `provider-${MARK_INTERNAL}`,
    staffLocked: true,
    internalNote: `${MARK_INTERNAL} nur intern`,
  });
  const internalAddress = await createAddress(netInternal.id, '10.88.4.10', {
    hostname: `mgmt-${MARK_INTERNAL}`,
  });

  // --- Benutzer: je Rolle einer, mit Session ------------------------------------------------
  const staffName = (role: string) => `${role} ${MARK_INTERNAL}`;
  const sa = await createSubject({
    label: 'SA',
    role: 'superadmin',
    displayName: staffName('Superadmin'),
  });
  const na = await createSubject({
    label: 'NA',
    role: 'netadmin',
    displayName: staffName('Netzadmin'),
  });
  const op = await createSubject({
    label: 'OP',
    role: 'operator',
    displayName: staffName('Operator'),
  });
  const ro = await createSubject({
    label: 'RO',
    role: 'readonly',
    displayName: staffName('Leser'),
  });
  const opSiteB = await createSubject({
    label: 'OP@BER1',
    role: 'operator',
    siteId: siteB.id,
    displayName: staffName('Operator Berlin'),
  });

  const aAdmin = await createSubject({
    label: 'KA (Kunde A)',
    role: 'customer_admin',
    customerId: customerA.id,
    displayName: 'Anna Alpha',
    email: 'anna@alpha.example.test',
  });
  const aUser = await createSubject({
    label: 'KB (Kunde A)',
    role: 'customer_user',
    customerId: customerA.id,
    displayName: 'Anton Alpha',
    email: 'anton@alpha.example.test',
  });
  const aRead = await createSubject({
    label: 'RO (Kunde A)',
    role: 'readonly',
    customerId: customerA.id,
    displayName: 'Agnes Alpha',
    email: 'agnes@alpha.example.test',
  });
  const bAdmin = await createSubject({
    label: 'KA (Kunde B)',
    role: 'customer_admin',
    customerId: customerB.id,
    displayName: `Berta ${MARK_B}`,
    email: `berta@${MARK_B}.example.test`,
  });
  const bUser = await createSubject({
    label: 'KB (Kunde B)',
    role: 'customer_user',
    customerId: customerB.id,
    displayName: `Bruno ${MARK_B}`,
    email: `bruno@${MARK_B}.example.test`,
  });

  return {
    siteA,
    siteB,
    customerA,
    customerB,
    vlanA,
    vlanB,
    root4,
    root6,
    netA,
    netA6,
    netB,
    netB6,
    netShared,
    netInternal,
    gatewayA,
    gatewayAVrrp,
    gatewayB,
    gatewayShared,
    gatewayInternal,
    dhcpA,
    addressA,
    lockedA,
    addressB,
    sharedA,
    sharedB,
    sharedInternal,
    internalAddress,
    subjects: { sa, na, op, ro, opSiteB, aAdmin, aUser, aRead, bAdmin, bUser },
  };
}

export type World = Awaited<ReturnType<typeof createWorld>>;

/** Die drei Kundenrollen von Kunde A – die „Angreifer“ der Mandantentests. */
export const customerASubjects = (world: World): Subject[] => [
  world.subjects.aAdmin,
  world.subjects.aUser,
  world.subjects.aRead,
];

// --- Zustand vergleichen -----------------------------------------------------------------

const json = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    typeof v === 'bigint'
      ? v.toString()
      : v && typeof v === 'object' && 'type' in v && v.type === 'Buffer' && 'data' in v
        ? Buffer.from(v.data as number[]).toString('hex')
        : v,
  );

/**
 * Abbild aller Zeilen, die Kunde A nicht ändern darf: Kundenstammdaten, alle Gateways, fremde
 * und interne Netze samt Einstellungen und Adressen, Benutzer und Rollen von Kunde B.
 * Zwei Abbilder sind genau dann gleich, wenn nichts davon geschrieben wurde.
 */
export async function snapshotForeignState(world: World): Promise<string> {
  const db = getDb();
  const foreignNetworks = [world.netB.id, world.netB6.id, world.netInternal.id];
  const foreignAddressIds = [
    world.addressB.id,
    world.sharedB.id,
    world.sharedInternal.id,
    world.internalAddress.id,
  ];
  const foreignPrefixes = [...foreignNetworks, world.root4.id, world.root6.id];
  const usersOfB = await db
    .select({
      id: users.id,
      email: users.email,
      status: users.status,
      displayName: users.displayName,
      deletedAt: users.deletedAt,
    })
    .from(users)
    .where(eq(users.customerId, world.customerB.id))
    .orderBy(users.id);
  return json({
    // Kundenstammdaten und Gateways darf kein Kunde ändern – auch nicht die eigenen.
    customers: await db.select().from(customers).orderBy(customers.id),
    gateways: await db.select().from(networkGateways).orderBy(networkGateways.id),
    prefixes: await db
      .select()
      .from(prefixes)
      .where(inArray(prefixes.id, foreignPrefixes))
      .orderBy(prefixes.id),
    settings: await db
      .select()
      .from(networkSettings)
      .where(inArray(networkSettings.prefixId, [...foreignNetworks, world.netShared.id]))
      .orderBy(networkSettings.prefixId),
    addressesInForeignNetworks: await db
      .select()
      .from(ipAddresses)
      .where(inArray(ipAddresses.prefixId, foreignNetworks))
      .orderBy(ipAddresses.id),
    foreignAddresses: await db
      .select()
      .from(ipAddresses)
      .where(inArray(ipAddresses.id, foreignAddressIds))
      .orderBy(ipAddresses.id),
    usersOfB,
    rolesOfB: await db
      .select()
      .from(roleAssignments)
      .where(
        inArray(
          roleAssignments.userId,
          usersOfB.map((user) => user.id),
        ),
      )
      .orderBy(roleAssignments.id),
    userCountOfB: usersOfB.length,
  });
}

/** Abbild aller Gateway-Zeilen (Adresszeile + `network_gateways`). */
export async function snapshotGateways(): Promise<string> {
  const db = getDb();
  return json({
    gateways: await db.select().from(networkGateways).orderBy(networkGateways.id),
    addresses: await db
      .select()
      .from(ipAddresses)
      .where(eq(ipAddresses.status, 'gateway'))
      .orderBy(ipAddresses.id),
    count: await db.execute(sql`SELECT COUNT(*) AS n FROM ip_addresses WHERE status = 'gateway'`),
  });
}

export async function addressRow(id: number) {
  const [row] = await getDb().select().from(ipAddresses).where(eq(ipAddresses.id, id));
  return row;
}

export async function prefixRow(id: number) {
  const [row] = await getDb().select().from(prefixes).where(eq(prefixes.id, id));
  return row;
}
