/**
 * AP-07 – Rechte je Rolle (Matrix A §2.2, Zeilen 4, 5, 14), Standort-Scope, API-Token und
 * Mandantentrennung: Kunde B gegen Objekte von Kunde A ⇒ 404 (nie ein Hinweis auf die Existenz).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { type Permission, matrixRow } from '@/server/authz/permissions';
import type { Actor } from '@/server/authz/types';
import type { Role } from '@/server/contracts/enums';
import { prefixCustomerDtoSchema, prefixStaffDtoSchema } from '@/server/contracts/prefixes';
import { prefixService } from '@/server/services/prefix';
import {
  MATRIX_ROLES,
  type TenantFixture,
  actorsForMatrix,
  asApiToken,
  createContainer,
  createNetwork,
  createTenantFixture,
  customerActor,
  staffActor,
} from '@tests/factories';
import { expectCode, prefixByCidr, prefixById } from './support/helpers';

vi.mock('@/lib/ip', async (importOriginal) =>
  (await import('./support/ip-lib')).withAlgorithmFallback(await importOriginal<object>()),
);

let f: TenantFixture;
let actors: Record<Role, Actor>;
/** Container, der Kunde A zugewiesen ist – auch für Kundenrollen sichtbar. */
let ownContainer: Awaited<ReturnType<typeof createContainer>>;
let serial = 0;

beforeAll(async () => {
  f = await createTenantFixture();
  actors = actorsForMatrix({ customerId: f.customerA.id });
  ownContainer = await createContainer('11.0.0.0/16', { customerId: f.customerA.id });
  await createNetwork('11.0.1.0/24', {
    parentId: ownContainer.id,
    customerId: null,
    effectiveCustomerId: f.customerA.id,
  });
});

/** Frischer, für alle Rollen sichtbarer Container (Kunde A zugewiesen über den Elternteil). */
async function freshOwnChild() {
  serial += 1;
  return createContainer(`11.0.${100 + serial}.0/24`, {
    parentId: ownContainer.id,
    customerId: null,
    effectiveCustomerId: f.customerA.id,
  });
}

const allowed = (permission: Permission, role: Role) =>
  matrixRow(permission).cells[role] !== 'deny';

/** Erlaubt ⇒ der Aufruf gelingt; nicht erlaubt ⇒ 403 `forbidden` (Objekt ist sichtbar). */
async function expectByMatrix(permission: Permission, role: Role, run: () => Promise<unknown>) {
  if (allowed(permission, role)) await run();
  else await expectCode(run(), 'forbidden');
}

describe.each(MATRIX_ROLES)('Matrix – Rolle %s', (role) => {
  it('Zeile 4 · prefix.read: list, get, children, ancestors, usage', async () => {
    const actor = actors[role];
    expect(allowed('prefix.read', role)).toBe(true);
    // Die je Rolle frisch angelegten Hilfs-Container (11.0.1xx.0/24) bleiben hier außen vor.
    const listed = (await prefixService.list(actor, { limit: 500 })).items
      .map((p) => p.cidr)
      .filter((cidr) => !/^11\.0\.1\d\d\./.test(cidr));
    const dto = await prefixService.get(actor, f.netA.id);
    await prefixService.children(actor, null);
    await prefixService.ancestors(actor, f.netA.id);
    await prefixService.usage(actor, f.netA.id);

    if (actor.type === 'staff') {
      expect(listed).toContain('10.1.2.0/24');
      expect(prefixStaffDtoSchema.strict().parse(dto)).toMatchObject({
        internalNote: 'intern: Vertrag 4711',
        effectiveCustomer: { id: f.customerA.id },
      });
    } else {
      // „eig.“: nur Objekte des eigenen Mandanten – und nur das Kunden-DTO.
      expect(listed).toEqual([
        '10.1.1.0/24',
        '10.1.3.0/24',
        '11.0.0.0/16',
        '11.0.1.0/24',
        '2001:db8:1::/64',
      ]);
      const parsed = prefixCustomerDtoSchema.strict().parse(dto);
      expect(parsed).not.toHaveProperty('internalNote');
      expect(parsed).not.toHaveProperty('customer');
      expect(parsed).not.toHaveProperty('version');
      // Der Elternprefix gehört dem Kunden nicht ⇒ nicht genannt.
      expect(parsed.parentId).toBeNull();
      expect(parsed.site).toEqual({ id: f.siteA.id, code: 'FRA1', name: 'Frankfurt 1' });
    }
  });

  it('Zeile 5 · prefix.write: anlegen, ändern, aufteilen, löschen, wiederherstellen, Papierkorb', async () => {
    const actor = actors[role];
    const cidr = `12.${MATRIX_ROLES.indexOf(role)}.0.0/16`;
    await expectByMatrix('prefix.write', role, () =>
      prefixService.createContainer(actor, { cidr, status: 'active' }),
    );
    expect((await prefixByCidr(cidr)) !== null).toBe(allowed('prefix.write', role));

    const target = await freshOwnChild();
    await expectByMatrix('prefix.write', role, () =>
      prefixService.updateContainer(actor, target.id, { version: 1, name: 'neu' }),
    );
    const afterUpdate = await prefixById(target.id);
    expect(afterUpdate.name).toBe(allowed('prefix.write', role) ? 'neu' : null);

    await expectByMatrix('prefix.write', role, () =>
      prefixService.split(actor, target.id, {
        prefixLen: 25,
        dryRun: true,
        version: afterUpdate.version,
      }),
    );
    await expectByMatrix('prefix.write', role, () =>
      prefixService.remove(actor, target.id, { version: afterUpdate.version }),
    );
    expect((await prefixById(target.id)).deletedAt !== null).toBe(allowed('prefix.write', role));

    await expectByMatrix('prefix.write', role, () => prefixService.listTrash(actor, { limit: 10 }));
    if (allowed('prefix.write', role)) {
      const restored = await prefixService.restore(actor, target.id);
      expect(restored.prefix.deletedAt).toBeNull();
    } else {
      // Gelöschtes ist für Kunden nie sichtbar; Betreiber ohne Recht erhalten 403.
      const deleted = await freshOwnChild();
      await prefixService.remove(actors.superadmin, deleted.id, { version: 1 });
      await expectCode(prefixService.restore(actor, deleted.id), 'forbidden');
      expect((await prefixById(deleted.id)).deletedAt).not.toBeNull();
    }
  });

  it('Zeile 14 · prefix.next_free: freie Blöcke und nächstes freies Netz (Vorschau)', async () => {
    const actor = actors[role];
    await expectByMatrix('prefix.next_free', role, () =>
      prefixService.freeBlocks(actor, ownContainer.id),
    );
    await expectByMatrix('prefix.next_free', role, () =>
      prefixService.nextFree(actor, ownContainer.id, {
        prefixLen: 24,
        count: 1,
        strategy: 'first_fit',
      }),
    );
  });
});

describe('Mandantentrennung: Kunde B gegen Objekte von Kunde A', () => {
  const targets = () => [f.netA.id, f.netA6.id, ownContainer.id];

  it.each(['customer_admin', 'customer_user', 'readonly'] as const)(
    '%s von Kunde B erhält für jede Funktion 404',
    async (role) => {
      const kundeB = customerActor(role, f.customerB.id);
      for (const id of targets()) {
        const calls: (() => Promise<unknown>)[] = [
          () => prefixService.get(kundeB, id),
          () => prefixService.children(kundeB, id),
          () => prefixService.ancestors(kundeB, id),
          () => prefixService.usage(kundeB, id),
          () => prefixService.updateContainer(kundeB, id, { version: 1, name: 'x' }),
          () => prefixService.remove(kundeB, id, { version: 1 }),
          () => prefixService.restore(kundeB, id),
          () => prefixService.split(kundeB, id, { prefixLen: 30, dryRun: true, version: 1 }),
          () => prefixService.freeBlocks(kundeB, id),
          () =>
            prefixService.nextFree(kundeB, id, { prefixLen: 30, count: 1, strategy: 'first_fit' }),
        ];
        for (const call of calls) await expectCode(call(), 'not_found');
      }
      const listed = (await prefixService.list(kundeB, { limit: 500 })).items.map((p) => p.cidr);
      expect(listed).toEqual(['10.1.2.0/24', '10.1.3.0/24']);
      const filtered = await prefixService.list(kundeB, {
        limit: 500,
        customerId: f.customerA.id,
      });
      expect(filtered.items).toEqual([]);
      expect(
        (await prefixService.list(kundeB, { limit: 500, contains: '10.1.1.10' })).items,
      ).toEqual([]);
      expect((await prefixService.list(kundeB, { limit: 500, q: 'Kunde A' })).items).toEqual([]);
    },
  );

  it('ein Reseller sieht beide Mandanten, sonst nichts', async () => {
    const reseller = customerActor('customer_admin', [f.customerA.id, f.customerB.id]);
    const listed = (await prefixService.list(reseller, { limit: 500 })).items.map((p) => p.cidr);
    expect(listed).toContain('10.1.1.0/24');
    expect(listed).toContain('10.1.2.0/24');
    expect(listed).not.toContain('10.2.1.0/24');
    expect(listed).not.toContain('10.0.0.0/8');
  });

  it('Kundensicht: oberste Ebene = eigene Prefixe ohne sichtbaren Elternteil; Baum darunter', async () => {
    const kundeA = customerActor('customer_user', f.customerA.id);
    const top = await prefixService.children(kundeA, null);
    expect(top.map((p) => [p.cidr, p.parentId])).toEqual([
      ['10.1.1.0/24', null],
      ['10.1.3.0/24', null],
      ['11.0.0.0/16', null],
      ['2001:db8:1::/64', null],
    ]);
    const below = await prefixService.children(kundeA, ownContainer.id);
    expect(below.map((p) => [p.cidr, p.parentId])).toContainEqual(['11.0.1.0/24', ownContainer.id]);
    const child = (await prefixByCidr('11.0.1.0/24'))!;
    expect((await prefixService.ancestors(kundeA, child.id)).map((p) => p.cidr)).toEqual([
      '11.0.0.0/16',
    ]);
    // Vorfahren, die dem Kunden nicht gehören, erscheinen nicht in den Brotkrumen.
    expect(await prefixService.ancestors(kundeA, f.netA.id)).toEqual([]);
  });

  it('geteiltes Netz: sichtbar mit CIDR, aber ohne interne Felder', async () => {
    const kundeA = customerActor('customer_user', f.customerA.id);
    const dto = await prefixService.get(kundeA, f.netShared.id);
    expect(prefixCustomerDtoSchema.strict().parse(dto)).toMatchObject({
      cidr: '10.1.3.0/24',
      usage: { unit: 'count', used: '1', total: null },
    });
    // Ein Kunde ohne Adresse in diesem Netz sieht es nicht.
    const fremd = customerActor('customer_user', await createCustomerId());
    await expectCode(prefixService.get(fremd, f.netShared.id), 'not_found');
  });
});

async function createCustomerId(): Promise<number> {
  const { createCustomer } = await import('@tests/factories');
  return (await createCustomer()).id;
}

describe('Standort-Scope', () => {
  it('Netzadmin Standort A: schreibt nur am eigenen Standort, liest zusätzlich Standortloses', async () => {
    const naA = staffActor('netadmin', { siteId: f.siteA.id });

    const listed = (await prefixService.list(naA, { limit: 500 })).items.map((p) => p.cidr);
    expect(listed).toContain('10.0.0.0/8');
    expect(listed).toContain('10.1.1.0/24');
    expect(listed).not.toContain('10.2.0.0/16');
    await expectCode(prefixService.get(naA, f.netSiteB.id), 'not_found');
    await expectCode(prefixService.get(naA, f.siteBContainer.id), 'not_found');

    // Unter dem eigenen Standort-Container: erlaubt, Standort wird geerbt.
    const own = await prefixService.createContainer(naA, {
      cidr: '10.1.64.0/18',
      status: 'active',
    });
    expect(own.site?.id).toBe(f.siteA.id);
    // Unter dem Container eines fremden Standorts: 403 – ohne Details zum fremden Standort.
    await expectCode(
      prefixService.createContainer(naA, { cidr: '10.2.64.0/18', status: 'active' }),
      'forbidden',
    );
    await expectCode(
      prefixService.createContainer(naA, {
        cidr: '10.2.128.0/18',
        status: 'active',
        siteId: f.siteA.id,
      }),
      'forbidden',
    );
    // Standortlose Objekte sind nur mit globalem Scope änderbar.
    await expectCode(
      prefixService.createContainer(naA, { cidr: '10.3.0.0/16', status: 'active' }),
      'forbidden',
    );
    await expectCode(
      prefixService.updateContainer(naA, f.root4.id, { version: 1, name: 'x' }),
      'forbidden',
    );
    await expectCode(prefixService.remove(naA, f.root4.id, { version: 1 }), 'forbidden');
    // Mit Standortangabe unterhalb eines standortlosen Containers: erlaubt.
    const sited = await prefixService.createContainer(naA, {
      cidr: '10.3.0.0/16',
      status: 'active',
      siteId: f.siteA.id,
    });
    expect(sited.site?.id).toBe(f.siteA.id);
    // Einen fremden Standort kann er weder wählen noch den eigenen Container dorthin verlegen.
    await expectCode(
      prefixService.createContainer(naA, {
        cidr: '10.4.0.0/16',
        status: 'active',
        siteId: f.siteB.id,
      }),
      'forbidden',
    );
    await expectCode(
      prefixService.updateContainer(naA, sited.id, { version: 1, siteId: f.siteB.id }),
      'forbidden',
    );
    await expectCode(
      prefixService.updateContainer(naA, sited.id, { version: 1, siteId: null }),
      'forbidden',
    );
  });

  it('freie Blöcke berücksichtigen auch Kinder, die der Akteur nicht sieht', async () => {
    const opA = staffActor('operator', { siteId: f.siteA.id });
    const visibleChildren = (await prefixService.children(opA, f.root4.id)).map((p) => p.cidr);
    expect(visibleChildren).not.toContain('10.2.0.0/16');
    const free = (await prefixService.freeBlocks(opA, f.root4.id)).map((b) => b.cidr);
    expect(free).not.toContain('10.2.0.0/16');
    expect(free).toEqual(
      (await prefixService.freeBlocks(staffActor('superadmin'), f.root4.id)).map((b) => b.cidr),
    );
    // Die Belegung der Wurzel zählt ebenfalls alle Kinder.
    expect(await prefixService.usage(opA, f.root4.id)).toEqual(
      await prefixService.usage(staffActor('superadmin'), f.root4.id),
    );
    // Schreiben darf der Operator nirgends.
    await expectCode(
      prefixService.createContainer(opA, { cidr: '10.1.200.0/24', status: 'active' }),
      'forbidden',
    );
  });
});

describe('API-Tokens', () => {
  it('Read-only-Token liest, schreibt aber nie; Token-Scopes begrenzen zusätzlich', async () => {
    const readOnly = asApiToken(staffActor('netadmin'), { readOnly: true });
    expect((await prefixService.list(readOnly, { limit: 5 })).items.length).toBeGreaterThan(0);
    await prefixService.freeBlocks(readOnly, f.root4.id);
    await expectCode(
      prefixService.createContainer(readOnly, { cidr: '13.0.0.0/8', status: 'active' }),
      'forbidden',
    );
    await expectCode(prefixService.remove(readOnly, f.root4.id, { version: 1 }), 'forbidden');

    const scoped = asApiToken(staffActor('netadmin'), { scopes: ['prefix.read'] });
    await prefixService.get(scoped, f.root4.id);
    await expectCode(prefixService.freeBlocks(scoped, f.root4.id), 'forbidden');
    await expectCode(
      prefixService.createContainer(scoped, { cidr: '13.0.0.0/8', status: 'active' }),
      'forbidden',
    );
    expect(await prefixByCidr('13.0.0.0/8')).toBeNull();
  });
});
