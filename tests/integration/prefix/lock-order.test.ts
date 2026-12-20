/**
 * AP-07/AP-08 – Sperrreihenfolge (A §1.4): Jede Strukturänderung sperrt als erste Anweisung
 * ihrer Transaktion den Adressraum der Familie; erst danach wird gelesen. Vorschauen und
 * „Netz bearbeiten“ ohne Standortwechsel sperren den Adressraum nicht.
 *
 * Dazu protokolliert ein Proxy um das Transaktions-Handle jede Anweisung in ihrer Reihenfolge.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type * as TxModule from '@/server/db/tx';
import { networkService } from '@/server/services/network';
import { prefixService } from '@/server/services/prefix';
import { createSite, staffActor } from '@tests/factories';
import { REASON, editFrom, gw, networkInput, settings } from '../network/support';

/** Je Transaktion die Anweisungen in Reihenfolge, z. B. `['lock:4', 'execute', 'select', …]`. */
const transactions = vi.hoisted(() => [] as string[][]);

vi.mock('@/server/db/tx', async (importOriginal) => {
  const actual = await importOriginal<typeof TxModule>();
  const STATEMENTS = ['select', 'selectDistinct', 'insert', 'update', 'delete', 'execute'];
  const logs = new WeakMap<object, string[]>();
  return {
    ...actual,
    withTx: ((fn, options) =>
      actual.withTx(async (tx) => {
        const entries: string[] = [];
        transactions.push(entries);
        const proxy = new Proxy(tx, {
          get(target, property, receiver) {
            const value = Reflect.get(target, property, receiver) as unknown;
            if (typeof value !== 'function') return value;
            if (STATEMENTS.includes(String(property))) entries.push(String(property));
            return value.bind(target);
          },
        });
        logs.set(proxy, entries);
        return fn(proxy);
      }, options)) as typeof actual.withTx,
    lockAddressSpace: (async (tx, family) => {
      logs.get(tx)?.push(`lock:${family}`);
      return actual.lockAddressSpace(tx, family);
    }) as typeof actual.lockAddressSpace,
  };
});

const admin = staffActor('netadmin');

/** Führt `run` aus und liefert die Anweisungsfolgen der dabei geöffneten Transaktionen. */
async function trace<T>(run: () => Promise<T>): Promise<{ result: T; txs: string[][] }> {
  const from = transactions.length;
  const result = await run();
  return { result, txs: transactions.slice(from) };
}

function expectLockFirst(txs: string[][], family: 4 | 6) {
  expect(txs).toHaveLength(1);
  // `lock:<family>` wird unmittelbar vor der Sperranweisung (`execute`) protokolliert.
  expect(txs[0]!.slice(0, 2)).toEqual([`lock:${family}`, 'execute']);
  expect(txs[0]!.length).toBeGreaterThan(2);
  expect(txs[0]!.filter((entry) => entry.startsWith('lock:'))).toHaveLength(1);
}

let rootId: number;

beforeAll(async () => {
  rootId = (await prefixService.createContainer(admin, { cidr: '10.0.0.0/8', status: 'active' }))
    .id;
  await prefixService.createContainer(admin, { cidr: '2001:db8::/32', status: 'active' });
});

describe('Strukturänderungen: lockAddressSpace ist die erste Anweisung', () => {
  it('createContainer (IPv4 und IPv6)', async () => {
    expectLockFirst(
      (
        await trace(() =>
          prefixService.createContainer(admin, { cidr: '10.1.0.0/16', status: 'active' }),
        )
      ).txs,
      4,
    );
    expectLockFirst(
      (
        await trace(() =>
          prefixService.createContainer(admin, { cidr: '2001:db8:1::/48', status: 'active' }),
        )
      ).txs,
      6,
    );
  });

  it('auch wenn die Änderung abgelehnt wird (Überlappung)', async () => {
    const { txs } = await trace(() =>
      prefixService
        .createContainer(admin, { cidr: '10.1.0.0/16', status: 'active' })
        .catch((error: { code?: string }) => error.code),
    );
    expect(txs[0]!.slice(0, 2)).toEqual(['lock:4', 'execute']);
  });

  it('updateContainer, split, remove, restore', async () => {
    const target = await prefixService.createContainer(admin, {
      cidr: '10.2.0.0/16',
      status: 'active',
    });
    const updated = await trace(() =>
      prefixService.updateContainer(admin, target.id, { version: 1, name: 'x' }),
    );
    expectLockFirst(updated.txs, 4);
    const split = await trace(() =>
      prefixService.split(admin, target.id, { prefixLen: 18, dryRun: false, version: 2 }),
    );
    expectLockFirst(split.txs, 4);

    const [child] = await prefixService.children(admin, target.id);
    const removed = await trace(() =>
      prefixService.remove(admin, child!.id, { version: child!.version }),
    );
    expectLockFirst(removed.txs, 4);
    const restored = await trace(() => prefixService.restore(admin, child!.id));
    expectLockFirst(restored.txs, 4);
  });

  it('createNetwork und allocate (inkl. Gateways)', async () => {
    const created = await trace(() =>
      networkService.createNetwork(
        admin,
        networkInput('10.3.0.0/24', {
          reason: REASON,
          settings: settings({ gateways: [gw('10.3.0.1')] }),
        }),
      ),
    );
    expectLockFirst(created.txs, 4);

    const pool = await prefixService.createContainer(admin, {
      cidr: '2001:db8:2::/48',
      status: 'active',
    });
    const { cidr: _cidr, ...network } = networkInput('::/0');
    const allocated = await trace(() =>
      prefixService.allocate(admin, pool.id, { prefixLen: 64, strategy: 'first_fit', network }),
    );
    expectLockFirst(allocated.txs, 6);
    expect(allocated.result.prefix.cidr).toBe('2001:db8:2::/64');

    // Netz löschen (Gateway-Zeilen entfallen) – ebenfalls zuerst der Adressraum.
    const removed = await trace(() =>
      prefixService.remove(admin, created.result.prefix.id, { version: 1 }),
    );
    expectLockFirst(removed.txs, 4);
  });
});

describe('ohne Adressraum-Sperre', () => {
  it('Vorschauen und Lesezugriffe sperren nichts', async () => {
    const dry = await trace(() =>
      prefixService
        .split(admin, rootId, { prefixLen: 9, dryRun: true, version: 1 })
        .catch(() => null),
    );
    expect(dry.txs.flat().filter((entry) => entry.startsWith('lock:'))).toEqual([]);
    const reads = await trace(async () => {
      await prefixService.nextFree(admin, rootId, {
        prefixLen: 24,
        count: 1,
        strategy: 'first_fit',
      });
      await prefixService.freeBlocks(admin, rootId);
      await prefixService.list(admin, { limit: 10 });
    });
    // Reine Lesezugriffe öffnen keine Transaktion.
    expect(reads.txs).toEqual([]);
  });

  it('„Netz bearbeiten“: Netzzeile sperren; Adressraum nur bei Standortwechsel', async () => {
    const network = await networkService.createNetwork(admin, networkInput('10.4.0.0/24'));
    const id = network.prefix.id;

    const preview = await trace(() =>
      networkService.previewEdit(admin, id, editFrom(network, { name: 'Vorschau' })),
    );
    expect(preview.txs.flat().filter((entry) => entry.startsWith('lock:'))).toEqual([]);
    expect(preview.txs.flat().some((entry) => ['insert', 'update', 'delete'].includes(entry))).toBe(
      false,
    );

    const renamed = await trace(() =>
      networkService.editNetwork(
        admin,
        id,
        editFrom(network, { name: 'umbenannt', settings: { gateways: [gw('10.4.0.1')] } }),
      ),
    );
    expect(renamed.txs).toHaveLength(1);
    // Erste Anweisung: die Netzzeile (`SELECT … FOR UPDATE`), kein Adressraum.
    expect(renamed.txs[0]![0]).toBe('select');
    expect(renamed.txs[0]!.filter((entry) => entry.startsWith('lock:'))).toEqual([]);

    // Standortwechsel betrifft die Hierarchie: Adressraum → Netzzeile.
    const site = await createSite();
    const moved = await trace(() =>
      networkService.editNetwork(admin, id, editFrom(renamed.result, { siteId: site.id })),
    );
    expect(moved.txs[0]!.slice(0, 3)).toEqual(['lock:4', 'execute', 'select']);
    expect(moved.result.prefix.site?.id).toBe(site.id);
  });
});
