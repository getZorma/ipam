/**
 * AP-08 – Gateway-Schutztest (A §2.3): Nur `createNetwork`/`editNetwork` können Gateway-Zeilen
 * schreiben. Jeder andere Schreibzugriff scheitert spätestens am Trigger (409
 * `gateway_protected`), und die Sitzungsvariable `@ipam_network_edit` ist nach jedem Lauf – auch
 * nach Fehlern – zurückgesetzt.
 *
 * Der Pool hat hier genau eine Verbindung: So ist sicher, dass die Prüfungen dieselbe
 * Verbindung sehen, auf der der Service gearbeitet hat.
 */
import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { NetworkStaffDto } from '@/server/contracts/networks';
import { getDb } from '@/server/db/client';
import { mapDbError } from '@/server/db/errors';
import { ipAddresses, networkGateways } from '@/server/db/schema';
import type * as GatewayAddressRepo from '@/server/repo/gateway-address-repo';
import type * as NetworkRepo from '@/server/repo/network-repo';
import { addressService } from '@/server/services/address';
import { networkService } from '@/server/services/network';
import { prefixService } from '@/server/services/prefix';
import {
  MATRIX_ROLES,
  createAddress,
  createCustomer,
  customerActor,
  staffActor,
} from '@tests/factories';
import { addressesOf, expectCode, gatewayRowsOf } from '../prefix/support/helpers';
import { REASON, editFrom, gw, networkInput, settings } from './support';

process.env.DB_POOL_SIZE = '1';

const failure = vi.hoisted(() => ({ insertGatewayAddress: false, insertGatewayRow: false }));

vi.mock('@/server/repo/gateway-address-repo', async (importOriginal) => {
  const actual = await importOriginal<typeof GatewayAddressRepo>();
  return {
    ...actual,
    insertGatewayAddress: (...args: Parameters<typeof actual.insertGatewayAddress>) =>
      failure.insertGatewayAddress
        ? Promise.reject(new Error('simulierter Fehler im Trigger-Kontext'))
        : actual.insertGatewayAddress(...args),
  };
});
vi.mock('@/server/repo/network-repo', async (importOriginal) => {
  const actual = await importOriginal<typeof NetworkRepo>();
  return {
    ...actual,
    insertGatewayRow: (...args: Parameters<typeof actual.insertGatewayRow>) =>
      failure.insertGatewayRow
        ? Promise.reject(new Error('simulierter Fehler im Trigger-Kontext'))
        : actual.insertGatewayRow(...args),
  };
});

const admin = staffActor('superadmin');
let network: NetworkStaffDto;
let gatewayAddressId: number;
let gatewayRowId: number;

async function sessionVariable(): Promise<unknown> {
  const [rows] = await getDb().execute(sql`SELECT @ipam_network_edit AS v`);
  return (rows as unknown as { v: unknown }[])[0]!.v;
}

/** Führt einen direkten DB-Zugriff aus und liefert den abgebildeten Fehlercode. */
async function rawWrite(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return 'ok';
  } catch (error) {
    return mapDbError(error)?.code;
  }
}

beforeAll(async () => {
  await prefixService.createContainer(admin, { cidr: '10.0.0.0/8', status: 'active' });
  network = await networkService.createNetwork(
    admin,
    networkInput('10.0.1.0/24', {
      reason: REASON,
      settings: settings({
        gateways: [gw('10.0.1.1', { isDefaultRoute: true }), gw('10.0.1.2', { role: 'secondary' })],
      }),
    }),
  );
  gatewayAddressId = network.gateways[0]!.addressId;
  gatewayRowId = network.gateways[0]!.id;
});

describe('Ebene 4 – Datenbank: Schreibzugriffe außerhalb von „Netz bearbeiten“', () => {
  it('lehnt jeden direkten Zugriff auf Gateway-Zeilen ab (409 gateway_protected)', async () => {
    const id = network.prefix.id;
    const normal = await createAddress(id, '10.0.1.50');
    const attempts: Record<string, () => Promise<unknown>> = {
      'Adresszeile mit status = gateway anlegen': () =>
        getDb()
          .insert(ipAddresses)
          .values({
            family: 4,
            address: Buffer.from('0000000000000000000000000a000109', 'hex'),
            addressText: '10.0.1.9',
            prefixId: id,
            status: 'gateway',
          }),
      'Gateway-Adresszeile ändern': () =>
        getDb()
          .update(ipAddresses)
          .set({ hostname: 'x' })
          .where(eq(ipAddresses.id, gatewayAddressId)),
      'Gateway-Adresszeile zurückstufen': () =>
        getDb()
          .update(ipAddresses)
          .set({ status: 'assigned' })
          .where(eq(ipAddresses.id, gatewayAddressId)),
      'normale Adresse zum Gateway machen': () =>
        getDb().update(ipAddresses).set({ status: 'gateway' }).where(eq(ipAddresses.id, normal.id)),
      'Gateway-Adresszeile löschen': () =>
        getDb().delete(ipAddresses).where(eq(ipAddresses.id, gatewayAddressId)),
      'Gateway-Zeile anlegen': () =>
        getDb()
          .insert(networkGateways)
          .values({ prefixId: id, ipAddressId: normal.id, role: 'secondary' }),
      'Gateway-Zeile ändern': () =>
        getDb()
          .update(networkGateways)
          .set({ role: 'anycast' })
          .where(eq(networkGateways.id, gatewayRowId)),
      'Gateway-Zeile löschen': () =>
        getDb().delete(networkGateways).where(eq(networkGateways.id, gatewayRowId)),
    };
    for (const [name, run] of Object.entries(attempts)) {
      expect(await rawWrite(run), name).toBe('gateway_protected');
    }
    expect((await gatewayRowsOf(id)).map((r) => [r.id, r.role])).toEqual([
      [network.gateways[0]!.id, 'primary'],
      [network.gateways[1]!.id, 'secondary'],
    ]);
    expect((await addressesOf(id)).map((a) => [a.addressText, a.status])).toEqual([
      ['10.0.1.1', 'gateway'],
      ['10.0.1.2', 'gateway'],
      ['10.0.1.50', 'assigned'],
    ]);
  });
});

describe('Sitzungsvariable @ipam_network_edit', () => {
  it('ist nach erfolgreichem createNetwork/editNetwork zurückgesetzt', async () => {
    expect(await sessionVariable()).toBeNull();
    const fresh = await networkService.createNetwork(
      admin,
      networkInput('10.0.2.0/24', {
        reason: REASON,
        settings: settings({ gateways: [gw('10.0.2.1')] }),
      }),
    );
    expect(await sessionVariable()).toBeNull();
    await networkService.editNetwork(
      admin,
      fresh.prefix.id,
      editFrom(fresh, { settings: { gateways: [gw('10.0.2.254')] } }),
    );
    expect(await sessionVariable()).toBeNull();
    // Direkt danach, auf derselben Verbindung: weiterhin geschützt.
    expect(
      await rawWrite(() =>
        getDb().delete(networkGateways).where(eq(networkGateways.prefixId, fresh.prefix.id)),
      ),
    ).toBe('gateway_protected');
  });

  it.each(['insertGatewayAddress', 'insertGatewayRow'] as const)(
    'ist nach einem Fehler innerhalb des Kontexts zurückgesetzt (%s)',
    async (step) => {
      const fresh = await networkService.createNetwork(
        admin,
        networkInput(step === 'insertGatewayAddress' ? '10.0.3.0/24' : '10.0.4.0/24', {
          reason: REASON,
          settings: settings({
            gateways: [gw(step === 'insertGatewayAddress' ? '10.0.3.1' : '10.0.4.1')],
          }),
        }),
      );
      const net = fresh.prefix.cidr.replace(/\.0\/24$/, '');
      failure[step] = true;
      try {
        await expect(
          networkService.editNetwork(
            admin,
            fresh.prefix.id,
            editFrom(fresh, {
              settings: { gateways: [gw(`${net}.1`), gw(`${net}.2`, { role: 'secondary' })] },
            }),
          ),
        ).rejects.toThrow('simulierter Fehler');
        await expect(
          networkService.createNetwork(
            admin,
            networkInput('10.0.99.0/24', {
              reason: REASON,
              settings: settings({ gateways: [gw('10.0.99.1')] }),
            }),
          ),
        ).rejects.toThrow('simulierter Fehler');
      } finally {
        failure[step] = false;
      }
      expect(await sessionVariable()).toBeNull();
      // Die Transaktion wurde vollständig zurückgerollt …
      expect(await gatewayRowsOf(fresh.prefix.id)).toHaveLength(1);
      expect(await addressesOf(fresh.prefix.id)).toHaveLength(1);
      expect((await networkService.get(admin, fresh.prefix.id)).prefix.version).toBe(1);
      // … und die Verbindung ist nicht „offen“ zurück im Pool.
      expect(
        await rawWrite(() =>
          getDb()
            .update(networkGateways)
            .set({ role: 'anycast' })
            .where(eq(networkGateways.prefixId, fresh.prefix.id)),
        ),
      ).toBe('gateway_protected');
    },
  );

  it('ist nach fachlichen Abbrüchen (Konflikt, Re-Auth, Version) zurückgesetzt', async () => {
    const id = network.prefix.id;
    await expectCode(
      networkService.editNetwork(
        admin,
        id,
        editFrom(network, {
          settings: { gateways: [gw('10.0.1.1', { isDefaultRoute: true }), gw('10.0.1.50')] },
        }),
      ),
      'gateway_conflict',
    );
    await expectCode(
      networkService.editNetwork(
        staffActor('superadmin', { reauthAt: null }),
        id,
        editFrom(network, { settings: { gateways: [] } }),
      ),
      'reauth_required',
    );
    await expectCode(
      networkService.editNetwork(admin, id, editFrom(network, { version: 99 })),
      'version_conflict',
    );
    expect(await sessionVariable()).toBeNull();
    expect(await gatewayRowsOf(id)).toHaveLength(2);
  });
});

describe('Ebene 1 und 3 – andere Services kommen nicht an Gateways', () => {
  it('Adresspflege: 409 gateway_protected für jede Rolle, auch Superadmin', async () => {
    const customer = await createCustomer();
    const id = network.prefix.id;
    for (const role of MATRIX_ROLES) {
      const actor =
        role === 'customer_admin' || role === 'customer_user'
          ? customerActor(role, customer.id)
          : staffActor(role);
      // Kundenrollen sehen dieses Netz nicht (404) – verändern können sie es ebenso wenig.
      const expected = actor.type === 'staff' ? 'gateway_protected' : 'not_found';
      await expectCode(
        addressService.update(actor, gatewayAddressId, { version: 1, hostname: 'x' }),
        expected,
      );
      await expectCode(addressService.release(actor, gatewayAddressId, { version: 1 }), expected);
      await expectCode(
        addressService.bulk(actor, { action: 'release', ids: [gatewayAddressId] }),
        expected,
      );
    }
    await expectCode(
      addressService.create(admin, id, { address: '10.0.1.1', status: 'assigned' }),
      'gateway_protected',
    );
    // „Nächste freie IP“ überspringt Gateways.
    const next = await addressService.nextFree(admin, id, { count: 2 });
    expect(next).toEqual(['10.0.1.3', '10.0.1.4']);
    expect((await addressesOf(id)).filter((a) => a.status === 'gateway')).toHaveLength(2);
    expect(await sessionVariable()).toBeNull();
  });

  it('Prefix-Service: keine generische Änderung an Netzen', async () => {
    await expectCode(
      prefixService.updateContainer(admin, network.prefix.id, { version: 1, name: 'x' }),
      'conflict',
    );
    // Löschen scheitert, solange außer Gateways noch Adressen im Netz liegen.
    await expectCode(
      prefixService.remove(admin, network.prefix.id, { version: 1 }),
      'network_not_empty',
    );
    expect(await gatewayRowsOf(network.prefix.id)).toHaveLength(2);
    expect(await sessionVariable()).toBeNull();
  });
});
