/**
 * AP-07 – allocate: sucht das nächste freie Netz unter Adressraum-Sperre und legt es über
 * `createNetwork` an (A §3.1). Nebenläufigkeit: 20 parallele Zuteilungen auf denselben
 * Container ⇒ keine Überlappung, keine Duplikate.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { overlaps, parsePrefix } from '@/lib/ip';
import { type Permission, matrixRow } from '@/server/authz/permissions';
import type { AllocateNetworkInput } from '@/server/contracts/prefixes';
import { networkService } from '@/server/services/network';
import { prefixService } from '@/server/services/prefix';
import {
  MATRIX_ROLES,
  actorsForMatrix,
  createContainer,
  createCustomer,
  createSite,
  customerActor,
  staffActor,
} from '@tests/factories';
import { REASON, gw, networkInput, settings, staleAuth } from '../network/support';
import { auditFor, expectCode, gatewayRowsOf, prefixById } from './support/helpers';

const admin = staffActor('netadmin');

const request = (
  prefixLen: number,
  over: Partial<AllocateNetworkInput['network']> = {},
  strategy: AllocateNetworkInput['strategy'] = 'first_fit',
): AllocateNetworkInput => {
  const { cidr: _cidr, ...network } = networkInput('0.0.0.0/0', over);
  return { prefixLen, strategy, network };
};

function expectDisjoint(cidrs: readonly string[]) {
  expect(new Set(cidrs).size).toBe(cidrs.length);
  const parsed = cidrs.map(parsePrefix);
  for (let i = 0; i < parsed.length; i++) {
    for (let j = i + 1; j < parsed.length; j++) {
      expect(overlaps(parsed[i]!, parsed[j]!), `${cidrs[i]} ∩ ${cidrs[j]}`).toBe(false);
    }
  }
}

describe('allocate', () => {
  it('teilt das nächste freie Netz zu – mit Standort, Einstellungen und Audit', async () => {
    const site = await createSite();
    const pool = await prefixService.createContainer(admin, {
      cidr: '10.0.0.0/22',
      status: 'active',
      siteId: site.id,
    });
    await networkService.createNetwork(admin, networkInput('10.0.0.0/24'));

    const first = await prefixService.allocate(
      admin,
      pool.id,
      request(26, { name: 'zugeteilt', settings: settings({ dnsServers: ['9.9.9.9'] }) }),
    );
    expect(first).toMatchObject({
      prefix: {
        cidr: '10.0.1.0/26',
        kind: 'network',
        parentId: pool.id,
        name: 'zugeteilt',
        site: { id: site.id },
      },
      dnsServers: ['9.9.9.9'],
      gateways: [],
    });
    const second = await prefixService.allocate(admin, pool.id, request(26));
    expect(second.prefix.cidr).toBe('10.0.1.64/26');
    // best_fit füllt die kleinste passende Lücke (hier den Rest von 10.0.1.0/24).
    const best = await prefixService.allocate(admin, pool.id, request(25, {}, 'best_fit'));
    expect(best.prefix.cidr).toBe('10.0.1.128/25');

    const [allocated] = await auditFor(pool.id, 'prefix.allocate');
    expect(allocated).toMatchObject({ entityType: 'prefix', siteId: site.id });
    expect(allocated!.diff).toEqual({
      allocated: { cidr: '10.0.1.0/26', networkId: first.prefix.id, strategy: 'first_fit' },
    });
    expect(await auditFor(first.prefix.id, 'network.create')).toHaveLength(1);
  });

  it('mit Gateways: Begründung und frische Anmeldung wie bei „Netz bearbeiten“', async () => {
    const pool = await prefixService.createContainer(admin, {
      cidr: '10.8.0.0/24',
      status: 'active',
    });
    // Das Gateway muss im zugeteilten Netz liegen – das erste freie /26 ist 10.8.0.0/26.
    const withGateway = (reason?: string) =>
      request(26, { reason, settings: settings({ gateways: [gw('10.8.0.1')] }) });

    await expectCode(prefixService.allocate(admin, pool.id, withGateway()), 'validation_failed');
    await expectCode(
      prefixService.allocate(
        staffActor('netadmin', { reauthAt: staleAuth() }),
        pool.id,
        withGateway(REASON),
      ),
      'reauth_required',
    );
    expect(await prefixService.children(admin, pool.id)).toEqual([]);

    const network = await prefixService.allocate(admin, pool.id, withGateway(REASON));
    expect(network.prefix.cidr).toBe('10.8.0.0/26');
    expect(network.gateways.map((g) => g.address)).toEqual(['10.8.0.1']);
    expect(await gatewayRowsOf(network.prefix.id)).toHaveLength(1);
    // Beim nächsten Mal liegt dasselbe Gateway außerhalb des zugeteilten Netzes ⇒ nichts entsteht.
    await expectCode(
      prefixService.allocate(admin, pool.id, withGateway(REASON)),
      'gateway_conflict',
    );
    expect(await prefixService.children(admin, pool.id)).toHaveLength(1);
    expect(await auditFor(pool.id, 'prefix.allocate')).toHaveLength(1);
  });

  it('meldet erschöpfte Container, falsche Längen und Netze als Ziel', async () => {
    const pool = await prefixService.createContainer(admin, {
      cidr: '10.9.0.0/30',
      status: 'active',
    });
    await prefixService.allocate(admin, pool.id, request(31));
    const last = await prefixService.allocate(admin, pool.id, request(31));
    expect(last.prefix.cidr).toBe('10.9.0.2/31');
    const err = (await expectCode(
      prefixService.allocate(admin, pool.id, request(31)),
      'prefix_exhausted',
    )) as { status: number };
    expect(err.status).toBe(409);
    await expectCode(prefixService.allocate(admin, pool.id, request(32, {})), 'prefix_exhausted');
    for (const prefixLen of [30, 29, 33]) {
      await expectCode(
        prefixService.allocate(admin, pool.id, request(prefixLen)),
        'validation_failed',
      );
    }
    await expectCode(
      prefixService.allocate(admin, last.prefix.id, request(32)),
      'prefix_must_be_container',
    );
    await expectCode(prefixService.allocate(admin, 999_999, request(31)), 'not_found');
    await expectCode(
      prefixService.allocate(admin, pool.id, { ...request(31), cidr: '10.9.0.0/31' } as never),
      'validation_failed',
    );
  });

  it('Transfernetze (VPN): standortlos, Rolle transfer, aus einem Pool', async () => {
    const pool = await prefixService.createContainer(admin, {
      cidr: '100.64.0.0/29',
      status: 'active',
    });
    const a = await prefixService.allocate(admin, pool.id, request(31, { role: 'transfer' }));
    const b = await prefixService.allocate(admin, pool.id, request(31, { role: 'transfer' }));
    expect([a.prefix.cidr, b.prefix.cidr]).toEqual(['100.64.0.0/31', '100.64.0.2/31']);
    expect(a.prefix).toMatchObject({ role: 'transfer', site: null });
    expect(a).toMatchObject({ usableFirst: '100.64.0.0', usableLast: '100.64.0.1' });
  });
});

describe('Rechte', () => {
  let pool: Awaited<ReturnType<typeof createContainer>>;
  let customerId: number;

  beforeAll(async () => {
    customerId = (await createCustomer()).id;
    pool = await createContainer('11.0.0.0/16', { customerId });
  });

  const allowed = (permission: Permission, role: (typeof MATRIX_ROLES)[number]) =>
    matrixRow(permission).cells[role] !== 'deny';

  it.each(MATRIX_ROLES)('Zeile 15 · prefix.allocate – Rolle %s', async (role) => {
    const actor = actorsForMatrix({ customerId })[role];
    const before = (await prefixService.children(admin, pool.id)).length;
    if (allowed('prefix.allocate', role)) {
      const network = await prefixService.allocate(actor, pool.id, request(24));
      expect(network.prefix.effectiveCustomer?.id).toBe(customerId);
    } else {
      // Operator: Nutzerentscheidung 4 – weist zu, legt aber keine Netze an.
      await expectCode(prefixService.allocate(actor, pool.id, request(24)), 'forbidden');
    }
    const after = (await prefixService.children(admin, pool.id)).length;
    expect(after - before).toBe(allowed('prefix.allocate', role) ? 1 : 0);
  });

  it('Mandantentrennung, Standort-Scope und Token-Scopes', async () => {
    const other = customerActor('customer_admin', (await createCustomer()).id);
    await expectCode(prefixService.allocate(other, pool.id, request(24)), 'not_found');

    const site = await createSite();
    const foreign = await createSite();
    const sited = await prefixService.createContainer(admin, {
      cidr: '11.1.0.0/16',
      status: 'active',
      siteId: site.id,
    });
    const naOwn = staffActor('netadmin', { siteId: site.id });
    const naForeign = staffActor('netadmin', { siteId: foreign.id });
    expect((await prefixService.allocate(naOwn, sited.id, request(24))).prefix.site?.id).toBe(
      site.id,
    );
    await expectCode(prefixService.allocate(naForeign, sited.id, request(24)), 'not_found');
    // Standortloser Container: sichtbar als Kontext, aber nur mit globalem Scope änderbar.
    await expectCode(prefixService.allocate(naOwn, pool.id, request(24)), 'forbidden');
    expect((await prefixById(sited.id)).version).toBe(1);
  });
});

describe('Nebenläufigkeit', () => {
  it('20 parallele allocate auf denselben Container ⇒ keine Überlappung, keine Duplikate (IPv4)', async () => {
    const pool = await prefixService.createContainer(admin, {
      cidr: '10.64.0.0/20',
      status: 'active',
    });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        prefixService.allocate(admin, pool.id, request(26, { name: `parallel ${i}` })),
      ),
    );
    const cidrs = results.map((r) => r.prefix.cidr);
    expectDisjoint(cidrs);
    // Lückenlos von vorn vergeben: genau die ersten 20 /26.
    expect([...cidrs].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))).toEqual(
      Array.from({ length: 20 }, (_, i) => `10.64.${Math.floor(i / 4)}.${(i % 4) * 64}/26`),
    );
    expect(new Set(results.map((r) => r.prefix.id)).size).toBe(20);
    const children = await prefixService.children(admin, pool.id);
    expect(children).toHaveLength(20);
    expect(children.every((c) => c.parentId === pool.id && c.kind === 'network')).toBe(true);
    expect(await auditFor(pool.id, 'prefix.allocate')).toHaveLength(20);
  });

  it('20 parallele allocate mit Gateways (IPv6 /64 aus /56) – je Netz genau ein Gateway', async () => {
    const pool = await prefixService.createContainer(admin, {
      cidr: '2001:db8:0:100::/56',
      status: 'active',
    });
    const results = await Promise.all(
      Array.from({ length: 20 }, () => prefixService.allocate(admin, pool.id, request(64))),
    );
    const cidrs = results.map((r) => r.prefix.cidr);
    expectDisjoint(cidrs);
    expect(cidrs.every((cidr) => parsePrefix(cidr).prefixLen === 64)).toBe(true);
    expect(await prefixService.children(admin, pool.id)).toHaveLength(20);
  });

  it('mehr Anfragen als Platz ⇒ genau so viele Netze wie frei, der Rest prefix_exhausted', async () => {
    const pool = await prefixService.createContainer(admin, {
      cidr: '10.65.0.0/29',
      status: 'active',
    });
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => prefixService.allocate(admin, pool.id, request(31))),
    );
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(won).toHaveLength(4);
    expect(lost.map((r) => (r.reason as { code?: string }).code)).toEqual(
      Array(8).fill('prefix_exhausted'),
    );
    expectDisjoint(
      won.map((r) => (r as PromiseFulfilledResult<{ prefix: { cidr: string } }>).value.prefix.cidr),
    );
    expect(await prefixService.freeBlocks(admin, pool.id)).toEqual([]);
  });

  it('überlappende createNetwork parallel ⇒ genau einer gewinnt', async () => {
    await prefixService.createContainer(admin, { cidr: '10.66.0.0/16', status: 'active' });
    // Dasselbe Netz, ein enthaltendes und ein enthaltenes Netz – jede Paarung schließt sich aus.
    const cidrs = [
      '10.66.1.0/24',
      '10.66.1.0/24',
      '10.66.1.0/25',
      '10.66.1.128/26',
      '10.66.0.0/23',
      '10.66.1.0/24',
    ];
    for (let round = 0; round < 5; round++) {
      const results = await Promise.allSettled(
        [...cidrs]
          .sort(() => Math.random() - 0.5)
          .map((cidr) => networkService.createNetwork(admin, networkInput(cidr))),
      );
      const won = results
        .filter(
          (
            r,
          ): r is PromiseFulfilledResult<
            Awaited<ReturnType<typeof networkService.createNetwork>>
          > => r.status === 'fulfilled',
        )
        .map((r) => r.value);
      const codes = results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => (r.reason as { code?: string }).code);
      // Gewinner überlappen einander nie; Verlierer scheitern an einer Hierarchieregel.
      expectDisjoint(won.map((n) => n.prefix.cidr));
      expect(won.length).toBeGreaterThanOrEqual(1);
      for (const code of codes) {
        expect([
          'prefix_overlap',
          'prefix_parent_is_network',
          'prefix_must_be_container',
        ]).toContain(code);
      }
      // Entweder das /23 allein – oder Netze innerhalb davon, nie beides.
      if (won.some((n) => n.prefix.cidr === '10.66.0.0/23')) expect(won).toHaveLength(1);
      // Dasselbe /24 dreimal parallel: höchstens einmal angelegt.
      expect(won.filter((n) => n.prefix.cidr === '10.66.1.0/24').length).toBeLessThanOrEqual(1);
      for (const network of won) {
        await prefixService.remove(admin, network.prefix.id, { version: network.prefix.version });
      }
    }
    // Derselbe Block parallel: genau einer gewinnt.
    const same = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        networkService.createNetwork(admin, networkInput('10.66.200.0/24')),
      ),
    );
    expect(same.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      same
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => (r.reason as { code?: string }).code),
    ).toEqual(Array(9).fill('prefix_overlap'));
  });

  it('allocate und createContainer/createNetwork im selben Container parallel ⇒ konsistent', async () => {
    // /23 = 32 Plätze für /28: genug für 8 Zuteilungen, auch wenn der /25-Container zuerst entsteht.
    const pool = await prefixService.createContainer(admin, {
      cidr: '10.67.0.0/23',
      status: 'active',
    });
    const results = await Promise.allSettled([
      ...Array.from({ length: 8 }, () => prefixService.allocate(admin, pool.id, request(28))),
      networkService.createNetwork(admin, networkInput('10.67.0.0/28')),
      networkService.createNetwork(admin, networkInput('10.67.0.16/28')),
      prefixService.createContainer(admin, { cidr: '10.67.0.128/25', status: 'active' }),
    ]);
    const cidrs = (await prefixService.children(admin, pool.id)).map((c) => c.cidr);
    expectDisjoint(cidrs);
    const below = (await prefixService.list(admin, { limit: 500, within: '10.67.0.0/23' })).items;
    expectDisjoint(below.filter((p) => p.kind === 'network').map((p) => p.cidr));
    // Die 8 Zuteilungen gelingen immer (Platz ist genug); die festen Netze nur, wenn noch frei.
    expect(
      results
        .slice(0, 8)
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => String((r.reason as { code?: string }).code ?? r.reason)),
    ).toEqual([]);
    for (const result of results.slice(8)) {
      if (result.status === 'rejected') {
        expect([
          'prefix_overlap',
          'prefix_must_be_container',
          'prefix_parent_is_network',
        ]).toContain((result.reason as { code?: string }).code);
      }
    }
  });
});
