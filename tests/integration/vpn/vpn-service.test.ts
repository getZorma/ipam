/**
 * AP-B4 – VPN-Dokumentation: Rechte je Rolle, Pools, automatische Transfernetze,
 * Überschneidungen (direkt/transitiv, Überschreiben), Lebenszyklus, Kunden ⇒ 403.
 *
 * `prefixService`/`networkService` sind bis zum Merge von AP-07/AP-08 Vertrags-Stubs (Proxies);
 * sie werden per `vi.mock` ersetzt (siehe fake-prefix-service.ts).
 */
import { and, eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@/server/authz/types';
import { createVpnTunnelInputSchema, type CreateVpnTunnelInput } from '@/server/contracts/vpn';
import { getDb } from '@/server/db/client';
import { auditLog, prefixes, vpnRoutes } from '@/server/db/schema';
import { AppError, ConflictError, ForbiddenError, NotFoundError } from '@/server/errors';
import { networkService } from '@/server/services/network';
import { prefixService } from '@/server/services/prefix';
import { vpnService } from '@/server/services/vpn';
import {
  type TenantFixture,
  createContainer,
  createGateway,
  createNetwork,
  createSite,
  createTenantFixture,
  customerActor,
  staffActor,
} from '@tests/factories';
import {
  fakeAllocate,
  fakeCreateContainer,
  fakeCreateNetwork,
  fakeRemove,
} from './fake-prefix-service';

vi.mock('@/server/services/prefix', () => ({
  prefixService: { allocate: vi.fn(), createContainer: vi.fn(), remove: vi.fn() },
}));
vi.mock('@/server/services/network', () => ({
  networkService: { createNetwork: vi.fn() },
}));

let f: TenantFixture;
let poolContainer: Awaited<ReturnType<typeof createContainer>>;
let poolId: number;

const sa = staffActor('superadmin');
const na = staffActor('netadmin');
const op = staffActor('operator');
const ro = staffActor('readonly');

let counter = 0;
const tunnelInput = (
  overrides: Partial<Record<string, unknown>> & { siteAId: number; siteBId: number },
) =>
  createVpnTunnelInputSchema.parse({
    name: `Tunnel ${++counter}`,
    type: 'wireguard',
    endpoints: { a: {}, b: {} },
    ...overrides,
  }) as CreateVpnTunnelInput;

async function expectError(
  promise: Promise<unknown>,
  type: new (...a: never[]) => AppError,
  code?: string,
) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(type);
  if (code) expect((error as AppError).code).toBe(code);
  return error as AppError;
}

beforeAll(async () => {
  f = await createTenantFixture();
  poolContainer = await createContainer('10.255.0.0/29', { name: 'Transfer-Pool' });
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prefixService.allocate).mockImplementation(fakeAllocate as never);
  vi.mocked(prefixService.createContainer).mockImplementation(fakeCreateContainer as never);
  vi.mocked(prefixService.remove).mockImplementation(fakeRemove as never);
  vi.mocked(networkService.createNetwork).mockImplementation(fakeCreateNetwork as never);
});

describe('Rechte (E3 vpn.read, E4 vpn.write)', () => {
  it('Kunden erhalten 403 bei jeder Funktion – auch Kunde-Admin', async () => {
    for (const actor of [
      customerActor('customer_admin', f.customerA.id),
      customerActor('customer_user', f.customerA.id),
      customerActor('readonly', f.customerA.id),
    ] as Actor[]) {
      await expectError(vpnService.listPools(actor), ForbiddenError);
      await expectError(vpnService.listTunnels(actor, { limit: 50 }), ForbiddenError);
      await expectError(vpnService.getTunnel(actor, 1), ForbiddenError);
      await expectError(vpnService.listConflicts(actor), ForbiddenError);
      await expectError(vpnService.listForSite(actor, f.siteA.id), ForbiddenError);
      await expectError(
        vpnService.checkPrefixConflicts(actor, f.siteA.id, '10.9.0.0/16'),
        ForbiddenError,
      );
      await expectError(
        vpnService.createPool(actor, {
          name: 'x',
          prefixId: poolContainer.id,
          allocPrefixLen: 31,
          isDefault: false,
          description: null,
        }),
        ForbiddenError,
      );
      await expectError(
        vpnService.createTunnel(actor, tunnelInput({ siteAId: f.siteA.id, siteBId: f.siteB.id })),
        ForbiddenError,
      );
    }
  });

  it('Pool anlegen: SA und NA (global) ja, Operator/Readonly nein', async () => {
    await expectError(
      vpnService.createPool(op, {
        name: 'op',
        prefixId: poolContainer.id,
        allocPrefixLen: 31,
        isDefault: false,
        description: null,
      }),
      ForbiddenError,
    );
    await expectError(
      vpnService.createPool(ro, {
        name: 'ro',
        prefixId: poolContainer.id,
        allocPrefixLen: 31,
        isDefault: false,
        description: null,
      }),
      ForbiddenError,
    );
    const pool = await vpnService.createPool(na, {
      name: 'Transfer v4',
      prefixId: poolContainer.id,
      allocPrefixLen: 31,
      isDefault: true,
      description: null,
    });
    poolId = pool.id;
    expect(pool).toMatchObject({
      family: 4,
      allocPrefixLen: 31,
      isDefault: true,
      prefix: { id: poolContainer.id, cidr: '10.255.0.0/29' },
      usage: { unit: 'children', used: '0', total: '8', percent: 0 },
    });
  });

  it('Standort-Netzadmin legt keinen standortlosen Pool an', async () => {
    const naSite = staffActor('netadmin', { siteId: f.siteA.id });
    await expectError(
      vpnService.createPool(naSite, {
        name: 'site',
        cidr: '10.254.0.0/24',
        allocPrefixLen: 31,
        isDefault: false,
        description: null,
      }),
      ForbiddenError,
    );
  });

  it('alle Betreiberrollen lesen Pools', async () => {
    for (const actor of [sa, na, op, ro, staffActor('readonly', { siteId: f.siteB.id })]) {
      expect((await vpnService.listPools(actor)).map((p) => p.id)).toContain(poolId);
    }
  });

  it('Tunnel anlegen nur SA/NA; Operator und Readonly ⇒ 403', async () => {
    for (const actor of [op, ro]) {
      await expectError(
        vpnService.createTunnel(actor, tunnelInput({ siteAId: f.siteA.id, siteBId: f.siteB.id })),
        ForbiddenError,
      );
    }
  });
});

describe('Pools', () => {
  it('Pool mit CIDR legt den Container über prefixService.createContainer() an', async () => {
    const pool = await vpnService.createPool(sa, {
      name: 'Transfer v6',
      cidr: '2001:db8:ffff::/120',
      allocPrefixLen: 127,
      isDefault: true,
      description: 'IPv6-Transfer',
    });
    expect(prefixService.createContainer).toHaveBeenCalledWith(
      sa,
      expect.objectContaining({ cidr: '2001:db8:ffff::/120', siteId: null }),
    );
    expect(pool).toMatchObject({ family: 6, allocPrefixLen: 127, isDefault: true });
  });

  it('lehnt ungültige Vergabelängen, Standort-Container und Netze ab', async () => {
    const err = await expectError(
      vpnService.createPool(sa, {
        name: 'bad-len',
        cidr: '10.253.0.0/24',
        allocPrefixLen: 29,
        isDefault: false,
        description: null,
      }),
      AppError,
      'validation_failed',
    );
    expect(err).toBeDefined();
    await expectError(
      vpnService.createPool(sa, {
        name: 'site-container',
        prefixId: f.siteAContainer.id,
        allocPrefixLen: 31,
        isDefault: false,
        description: null,
      }),
      AppError,
      'validation_failed',
    );
    await expectError(
      vpnService.createPool(sa, {
        name: 'network',
        prefixId: f.netA.id,
        allocPrefixLen: 31,
        isDefault: false,
        description: null,
      }),
      AppError,
      'validation_failed',
    );
  });

  it('nur ein Standardpool je Familie', async () => {
    const other = await createContainer('10.252.0.0/24');
    const second = await vpnService.createPool(sa, {
      name: 'Zweiter v4',
      prefixId: other.id,
      allocPrefixLen: 30,
      isDefault: true,
      description: null,
    });
    let pools = await vpnService.listPools(sa);
    expect(pools.filter((p) => p.family === 4 && p.isDefault).map((p) => p.id)).toEqual([
      second.id,
    ]);
    await vpnService.updatePool(sa, poolId, { isDefault: true });
    pools = await vpnService.listPools(sa);
    expect(pools.filter((p) => p.family === 4 && p.isDefault).map((p) => p.id)).toEqual([poolId]);
    await vpnService.deletePool(sa, second.id);
    expect((await vpnService.listPools(sa)).map((p) => p.id)).not.toContain(second.id);
  });
});

describe('Tunnel und Transfernetze', () => {
  let tunnelId: number;

  it('vergibt das Transfernetz automatisch aus dem Standardpool (Rolle transfer, ohne Standort)', async () => {
    const tunnel = await vpnService.createTunnel(
      na,
      tunnelInput({
        name: 'FRA1-BER1',
        siteAId: f.siteA.id,
        siteBId: f.siteB.id,
        endpoints: {
          a: { deviceName: 'fra-fw1', publicEndpoint: 'fra.example.test', port: 51820 },
          b: { deviceName: 'ber-fw1', publicKey: `${'A'.repeat(43)}=` },
        },
      }),
    );
    tunnelId = tunnel.id;
    expect(prefixService.allocate).toHaveBeenCalledWith(
      na,
      poolContainer.id,
      expect.objectContaining({
        prefixLen: 31,
        network: expect.objectContaining({ role: 'transfer', siteId: null }),
      }),
    );
    expect(tunnel.transferPrefix?.cidr).toBe('10.255.0.0/31');
    expect(tunnel.pool).toEqual({ id: poolId, name: 'Transfer v4' });
    expect(tunnel.endpoints.a).toMatchObject({ tunnelIp: '10.255.0.0', site: { id: f.siteA.id } });
    expect(tunnel.endpoints.b).toMatchObject({ tunnelIp: '10.255.0.1', site: { id: f.siteB.id } });
    const [prefix] = await getDb()
      .select()
      .from(prefixes)
      .where(eq(prefixes.id, tunnel.transferPrefix!.id));
    expect(prefix).toMatchObject({ kind: 'network', role: 'transfer', siteId: null });

    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'vpn.tunnel.create'), eq(auditLog.entityId, tunnel.id)));
    expect(entry).toBeDefined();
  });

  it('nächster Tunnel erhält das nächste freie /31; Pool erschöpft ⇒ prefix_exhausted', async () => {
    const siteC = await createSite({ code: 'HAM1' });
    const t2 = await vpnService.createTunnel(
      sa,
      tunnelInput({ siteAId: f.siteA.id, siteBId: siteC.id }),
    );
    const t3 = await vpnService.createTunnel(
      sa,
      tunnelInput({ siteAId: f.siteB.id, siteBId: siteC.id }),
    );
    const t4 = await vpnService.createTunnel(
      sa,
      tunnelInput({ siteAId: siteC.id, siteBId: f.siteA.id }),
    );
    expect([t2, t3, t4].map((t) => t.transferPrefix?.cidr)).toEqual([
      '10.255.0.2/31',
      '10.255.0.4/31',
      '10.255.0.6/31',
    ]);
    await expectError(
      vpnService.createTunnel(sa, tunnelInput({ siteAId: f.siteB.id, siteBId: siteC.id })),
      ConflictError,
      'prefix_exhausted',
    );
    // Aufräumen: Tunnel stilllegen und löschen gibt die Transfernetze frei.
    for (const t of [t2, t3, t4]) {
      const decommissioned = await vpnService.updateTunnel(sa, t.id, {
        ...updateFrom(t),
        status: 'decommissioned',
      });
      await vpnService.deleteTunnel(sa, t.id, { version: decommissioned.version });
    }
    expect(prefixService.remove).toHaveBeenCalledTimes(3);
  });

  it('manuelles Transfernetz über networkService.createNetwork(); Überlappung ⇒ 409', async () => {
    const siteD = await createSite({ code: 'MUC1' });
    const tunnel = await vpnService.createTunnel(
      sa,
      tunnelInput({
        siteAId: siteD.id,
        siteBId: f.siteB.id,
        transferNetwork: { mode: 'manual', cidr: '172.31.255.0/30' },
      }),
    );
    expect(tunnel.transferPrefix?.cidr).toBe('172.31.255.0/30');
    expect(tunnel.pool).toBeNull();
    expect(tunnel.endpoints.a.tunnelIp).toBe('172.31.255.1');
    expect(tunnel.endpoints.b.tunnelIp).toBe('172.31.255.2');
    await expectError(
      vpnService.createTunnel(
        sa,
        tunnelInput({
          siteAId: siteD.id,
          siteBId: f.siteA.id,
          transferNetwork: { mode: 'manual', cidr: '172.31.255.0/31' },
        }),
      ),
      ConflictError,
      'prefix_overlap',
    );
  });

  it('gibt ein bereits vergebenes Transfernetz frei, wenn das Anlegen danach scheitert', async () => {
    const siteE = await createSite({ code: 'STR1' });
    vi.mocked(prefixService.remove).mockClear();
    // Gateway eines Netzes an einem anderen Standort ⇒ Validierungsfehler nach der Vergabe.
    await expectError(
      vpnService
        .createTunnel(
          sa,
          tunnelInput({
            siteAId: siteE.id,
            siteBId: f.siteB.id,
            transferNetwork: { mode: 'none' },
          }),
        )
        .then(async () =>
          vpnService.createTunnel(
            sa,
            tunnelInput({
              siteAId: siteE.id,
              siteBId: f.siteA.id,
              transferNetwork: { mode: 'manual', cidr: '172.31.254.0/31' },
              endpoints: { a: { gatewayId: 999_999 }, b: {} },
            }),
          ),
        ),
      AppError,
      'validation_failed',
    );
    expect(prefixService.remove).toHaveBeenCalledTimes(1);
  });

  it('Endpunkt-Gateway muss am Standort der Seite liegen', async () => {
    const siteF = await createSite({ code: 'KOE1' });
    const net = await createNetwork('10.60.1.0/24', { siteId: siteF.id });
    const gw = await createGateway(net.id, '10.60.1.1');
    const tunnel = await vpnService.createTunnel(
      sa,
      tunnelInput({
        siteAId: siteF.id,
        siteBId: f.siteB.id,
        transferNetwork: { mode: 'none' },
        endpoints: { a: { gatewayId: gw.gatewayId }, b: {} },
      }),
    );
    expect(tunnel.endpoints.a.gatewayId).toBe(gw.gatewayId);
    await expectError(
      vpnService.createTunnel(
        sa,
        tunnelInput({
          siteAId: f.siteB.id,
          siteBId: siteF.id,
          transferNetwork: { mode: 'none' },
          endpoints: { a: { gatewayId: gw.gatewayId }, b: {} },
        }),
      ),
      AppError,
      'validation_failed',
    );
  });

  it('Ändern mit Version; veraltete Version ⇒ version_conflict', async () => {
    const tunnel = await vpnService.getTunnel(ro, tunnelId);
    const updated = await vpnService.updateTunnel(na, tunnelId, {
      ...updateFrom(tunnel),
      status: 'active',
      mtu: 1420,
      secretLocation: 'Passwort-Tresor, Eintrag VPN/FRA1-BER1',
    });
    expect(updated).toMatchObject({ status: 'active', mtu: 1420, version: tunnel.version + 1 });
    // Tunnel-IPs bleiben erhalten (Standard aus dem Transfernetz).
    expect(updated.endpoints.a.tunnelIp).toBe('10.255.0.0');
    await expectError(
      vpnService.updateTunnel(na, tunnelId, { ...updateFrom(tunnel), status: 'disabled' }),
      ConflictError,
      'version_conflict',
    );
  });

  it('Tunnel-IP außerhalb des Transfernetzes wird abgelehnt', async () => {
    const tunnel = await vpnService.getTunnel(sa, tunnelId);
    const input = updateFrom(tunnel);
    input.endpoints.a.tunnelIp = '10.9.9.9';
    await expectError(vpnService.updateTunnel(sa, tunnelId, input), AppError, 'validation_failed');
  });

  it('Löschen nur im Status decommissioned', async () => {
    const tunnel = await vpnService.getTunnel(sa, tunnelId);
    await expectError(
      vpnService.deleteTunnel(sa, tunnelId, { version: tunnel.version }),
      ConflictError,
      'conflict',
    );
    await expectError(vpnService.deletePool(sa, poolId), ConflictError, 'conflict');
  });

  it('Standort-Scope: sieht Tunnel mit eigener Seite, fremde nicht (404)', async () => {
    const siteX = await createSite({ code: 'X1' });
    const siteY = await createSite({ code: 'Y1' });
    const foreign = await vpnService.createTunnel(
      sa,
      tunnelInput({ siteAId: siteX.id, siteBId: siteY.id, transferNetwork: { mode: 'none' } }),
    );
    const opA = staffActor('operator', { siteId: f.siteA.id });
    const page = await vpnService.listTunnels(opA, { limit: 100 });
    expect(page.items.map((t) => t.id)).toContain(tunnelId);
    expect(page.items.map((t) => t.id)).not.toContain(foreign.id);
    await expectError(vpnService.getTunnel(opA, foreign.id), NotFoundError);
    expect((await vpnService.getTunnel(opA, tunnelId)).siteB.id).toBe(f.siteB.id);
    // Netzadmin mit Standort-Scope A darf den Tunnel A↔B nicht ändern (Seite B fehlt).
    const naA = staffActor('netadmin', { siteId: f.siteA.id });
    const tunnel = await vpnService.getTunnel(naA, tunnelId);
    await expectError(vpnService.updateTunnel(naA, tunnelId, updateFrom(tunnel)), ForbiddenError);
    expect((await vpnService.listForSite(opA, f.siteA.id)).map((t) => t.id)).toContain(tunnelId);
    await expectError(vpnService.listForSite(opA, f.siteB.id), NotFoundError);
  });

  it('Keyset-Paginierung über Name und ID', async () => {
    const first = await vpnService.listTunnels(sa, { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = await vpnService.listTunnels(sa, { limit: 100, cursor: first.nextCursor! });
    const ids = [...first.items, ...second.items].map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    const all = await vpnService.listTunnels(sa, { limit: 500 });
    expect(ids).toEqual(all.items.map((t) => t.id));
  });
});

describe('Überschneidungen', () => {
  it('direkt: Custom-Route an Seite B überlappt Prefix von Standort A ⇒ 409 vpn_overlap', async () => {
    const siteM = await createSite({ code: 'OVL1' });
    const siteN = await createSite({ code: 'OVL2' });
    await createContainer('10.70.0.0/16', { siteId: siteM.id });
    const error = await expectError(
      vpnService.createTunnel(
        na,
        tunnelInput({
          siteAId: siteM.id,
          siteBId: siteN.id,
          transferNetwork: { mode: 'none' },
          routes: [{ direction: 'b_to_a', kind: 'custom', cidr: '10.70.8.0/24' }],
        }),
      ),
      ConflictError,
      'vpn_overlap',
    );
    expect(error.details?.conflicts).toEqual([
      expect.objectContaining({
        kind: 'direct',
        cidrA: '10.70.0.0/16',
        cidrB: '10.70.8.0/24',
        overridden: false,
      }),
    ]);
    expect(prefixService.allocate).not.toHaveBeenCalled();

    // Überschreiben mit Begründung: Route erhält nat = true, Audit vpn.overlap.overridden.
    const tunnel = await vpnService.createTunnel(
      na,
      tunnelInput({
        name: 'OVL1-OVL2',
        siteAId: siteM.id,
        siteBId: siteN.id,
        transferNetwork: { mode: 'none' },
        routes: [{ direction: 'b_to_a', kind: 'custom', cidr: '10.70.8.0/24' }],
        overrideConflicts: { reason: 'NAT auf der Firewall in OVL2' },
      }),
    );
    expect(tunnel.routes).toEqual([expect.objectContaining({ cidr: '10.70.8.0/24', nat: true })]);
    expect(tunnel.conflictCount).toBe(0);
    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'vpn.overlap.overridden'), eq(auditLog.entityId, tunnel.id)));
    expect(entry).toMatchObject({ reason: 'NAT auf der Firewall in OVL2' });

    const conflicts = await vpnService.listConflicts(op);
    expect(conflicts).toContainEqual(
      expect.objectContaining({ tunnelIds: [tunnel.id], overridden: true, cidrB: '10.70.8.0/24' }),
    );

    // Ändern ohne neue Überschneidung behält nat bei.
    const updated = await vpnService.updateTunnel(na, tunnel.id, {
      ...updateFrom(tunnel),
      notes: 'geändert',
    });
    expect(updated.routes[0]!.nat).toBe(true);
    const routes = await getDb().select().from(vpnRoutes).where(eq(vpnRoutes.tunnelId, tunnel.id));
    expect(routes).toHaveLength(1);
  });

  it('transitiv: A–B–C über Transit-Tunnel; Überschneidung A/C blockiert', async () => {
    const a = await createSite({ code: 'TRA' });
    const b = await createSite({ code: 'TRB' });
    const c = await createSite({ code: 'TRC' });
    await createContainer('10.80.0.0/16', { siteId: a.id });
    const ab = await vpnService.createTunnel(
      sa,
      tunnelInput({
        siteAId: a.id,
        siteBId: b.id,
        transit: true,
        transferNetwork: { mode: 'none' },
      }),
    );
    // B–C ohne Transit: keine Verbindung A–C ⇒ erlaubt.
    const bc = await vpnService.createTunnel(
      sa,
      tunnelInput({
        siteAId: b.id,
        siteBId: c.id,
        transferNetwork: { mode: 'none' },
        routes: [{ direction: 'b_to_a', kind: 'custom', cidr: '10.80.1.0/24' }],
      }),
    );
    // Transit einschalten verbindet A und C ⇒ 409.
    const error = await expectError(
      vpnService.updateTunnel(sa, bc.id, { ...updateFrom(bc), transit: true }),
      ConflictError,
      'vpn_overlap',
    );
    expect(error.details?.conflicts).toEqual([
      expect.objectContaining({
        kind: 'transitive',
        siteA: expect.objectContaining({ id: a.id }),
        siteB: expect.objectContaining({ id: c.id }),
        tunnelIds: [ab.id, bc.id],
      }),
    ]);
  });

  it('checkPrefixConflicts meldet, was ein neuer Prefix an einem verbundenen Standort auslöst', async () => {
    const p = await createSite({ code: 'PCA' });
    const q = await createSite({ code: 'PCB' });
    await vpnService.createTunnel(
      sa,
      tunnelInput({
        siteAId: p.id,
        siteBId: q.id,
        transferNetwork: { mode: 'none' },
        routes: [{ direction: 'b_to_a', kind: 'custom', cidr: '192.168.50.0/24' }],
      }),
    );
    const conflicts = await vpnService.checkPrefixConflicts(na, p.id, '192.168.50.0/25');
    expect(conflicts).toEqual([
      expect.objectContaining({
        kind: 'direct',
        cidrA: '192.168.50.0/25',
        cidrB: '192.168.50.0/24',
      }),
    ]);
    expect(await vpnService.checkPrefixConflicts(na, p.id, '192.168.51.0/24')).toEqual([]);
  });

  it('Kunden sehen keine Konflikte (403)', async () => {
    await expectError(
      vpnService.listConflicts(customerActor('customer_admin', f.customerB.id)),
      ForbiddenError,
    );
  });
});

/** Zielzustand für `updateTunnel` aus einem DTO. */
function updateFrom(t: Awaited<ReturnType<typeof vpnService.getTunnel>>) {
  const endpoint = (e: typeof t.endpoints.a) => ({
    deviceName: e.deviceName,
    gatewayId: e.gatewayId,
    publicEndpoint: e.publicEndpoint,
    port: e.port,
    tunnelIp: e.tunnelIp,
    publicKey: e.publicKey,
    ikeId: e.ikeId,
    asn: e.asn,
    keepalive: e.keepalive,
  });
  return {
    name: t.name,
    type: t.type,
    status: t.status,
    routing: t.routing,
    transit: t.transit,
    mtu: t.mtu,
    secretLocation: t.secretLocation,
    notes: t.notes,
    endpoints: { a: endpoint(t.endpoints.a), b: endpoint(t.endpoints.b) },
    routes: t.routes.map((r) => ({
      direction: r.direction,
      kind: r.kind,
      prefixId: r.prefix?.id ?? null,
      cidr: r.kind === 'custom' ? r.cidr : null,
      metric: r.metric,
    })),
    version: t.version,
  };
}
