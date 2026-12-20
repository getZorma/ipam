/**
 * AP-03: auditService (search, history, recent), Kundensicht, Sichtfilter, Paginierung.
 */
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { audit } from '@/server/audit';
import { systemActor } from '@/server/authz/actor';
import type { Actor } from '@/server/authz/types';
import {
  type AuditEntryInput,
  auditCustomerDtoSchema,
  auditStaffDtoSchema,
} from '@/server/contracts/audit';
import { getDb } from '@/server/db/client';
import { auditLog, prefixes } from '@/server/db/schema';
import { withTx } from '@/server/db/tx';
import { ForbiddenError, NotFoundError, ValidationError } from '@/server/errors';
import { auditService } from '@/server/services/audit';
import {
  MATRIX_ROLES,
  type TenantFixture,
  actorsForMatrix,
  createTenantFixture,
  createUser,
  customerActor,
  staffActor,
} from '@tests/factories';

let f: TenantFixture;
let netadmin: Actor;
let klara: Actor;
let staffUserId: number;
let customerUserBId: number;

async function write(actor: Parameters<typeof audit.record>[1], entry: AuditEntryInput) {
  await withTx((tx) => audit.record(tx, actor, entry));
}

beforeAll(async () => {
  f = await createTenantFixture();
  const staffUser = await createUser({ displayName: 'Nina Netz' });
  staffUserId = staffUser.id;
  const customerUser = await createUser({ customerId: f.customerA.id, displayName: 'Klara Kunde' });
  const customerUserB = await createUser({ customerId: f.customerB.id, displayName: 'Bernd B' });
  customerUserBId = customerUserB.id;
  netadmin = staffActor('netadmin', { userId: staffUser.id, displayName: 'Nina Netz' });
  klara = customerActor('customer_user', f.customerA.id, {
    userId: customerUser.id,
    displayName: 'Klara Kunde',
  });

  // Netz A (Kunde A, Standort A): Prefix- und Netz-Einträge
  await write(netadmin, {
    action: 'prefix.create',
    entityType: 'prefix',
    entityId: f.netA.id,
    entityLabel: f.netA.cidr,
    customerId: null,
    siteId: f.siteA.id,
    diff: audit.snapshot('created', { cidr: f.netA.cidr, internalNote: 'intern: Vertrag 4711' }),
  });
  await write(netadmin, {
    action: 'assignment.prefix.assign',
    entityType: 'network',
    entityId: f.netA.id,
    entityLabel: f.netA.cidr,
    customerId: f.customerA.id,
    siteId: f.siteA.id,
    diff: { customerId: [null, f.customerA.id] },
  });
  await write(netadmin, {
    action: 'network.gateways.update',
    entityType: 'network',
    entityId: f.netA.id,
    entityLabel: f.netA.cidr,
    customerId: f.customerA.id,
    siteId: f.siteA.id,
    diff: audit.diff(
      { gateways: [{ address: '10.1.1.1', device: 'rtr1' }], internalNote: 'a' },
      { gateways: [{ address: '10.1.1.254', device: 'rtr2' }], internalNote: 'b' },
    ),
    reason: 'Umstellung auf VRRP',
  });
  // Adresse A: Änderung durch Kundenbenutzer und durch Betreiber
  await write(klara, {
    action: 'address.update',
    entityType: 'address',
    entityId: f.addressA.id,
    entityLabel: '10.1.1.10',
    customerId: f.customerA.id,
    siteId: f.siteA.id,
    diff: { hostname: ['alt.kunde-a.test', 'web.kunde-a.test'] },
  });
  await write(netadmin, {
    action: 'address.update',
    entityType: 'address',
    entityId: f.addressA.id,
    entityLabel: '10.1.1.10',
    customerId: f.customerA.id,
    siteId: f.siteA.id,
    diff: { staffLocked: [false, true], internalNote: [null, 'Firewall'] },
  });
  // Netz B (Kunde B)
  await write(netadmin, {
    action: 'network.update',
    entityType: 'network',
    entityId: f.netB.id,
    entityLabel: f.netB.cidr,
    customerId: f.customerB.id,
    siteId: f.siteA.id,
    diff: { name: ['B alt', 'B neu'] },
  });
  // Geteiltes Netz (kein Kunde)
  await write(netadmin, {
    action: 'network.update',
    entityType: 'network',
    entityId: f.netShared.id,
    entityLabel: f.netShared.cidr,
    customerId: null,
    siteId: f.siteA.id,
    diff: { name: ['alt', 'Geteiltes Netz'] },
  });
  // Standort B
  await write(netadmin, {
    action: 'network.update',
    entityType: 'network',
    entityId: f.netSiteB.id,
    entityLabel: f.netSiteB.cidr,
    customerId: null,
    siteId: f.siteB.id,
    diff: { name: ['alt', 'Berlin intern'] },
  });
  // Kunde A (Stammdaten)
  await write(netadmin, {
    action: 'customer.update',
    entityType: 'customer',
    entityId: f.customerA.id,
    entityLabel: 'Kunde A',
    diff: {
      name: ['Kunde A alt', 'Kunde A'],
      status: ['suspended', 'active'],
      internalNote: ['x', 'y'],
    },
  });
  // Auth-Ereignis eines Kundenbenutzers (für Kunden nie sichtbar)
  await write(klara, {
    action: 'auth.login.success',
    entityType: 'session',
    entityId: null,
    customerId: f.customerA.id,
  });
  await write(systemActor('test'), {
    action: 'auth.login.failure',
    entityType: 'session',
    entityId: null,
  });
  // Benutzer
  await write(netadmin, {
    action: 'user.update',
    entityType: 'user',
    entityId: customerUserB.id,
    entityLabel: 'Bernd B',
    customerId: f.customerB.id,
    diff: { displayName: ['Bernd', 'Bernd B'] },
  });
});

const actions = (items: { action: string }[]) => items.map((i) => i.action);

describe('search()', () => {
  it.each(MATRIX_ROLES)('Recht audit.read je Rolle: %s', async (role) => {
    const actor = actorsForMatrix({ customerId: f.customerA.id })[role];
    const allowed = ['superadmin', 'netadmin', 'readonly'].includes(role);
    const result = auditService.search(actor, { limit: 5 });
    if (allowed) await expect(result).resolves.toHaveProperty('items');
    else await expect(result).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('liefert Staff-DTOs mit allen Feldern, neueste zuerst', async () => {
    const page = await auditService.search(staffActor('superadmin'), { limit: 500 });
    expect(page.items.length).toBe(12);
    for (const item of page.items) auditStaffDtoSchema.strict().parse(item);
    const ts = page.items.map((i) => `${i.ts}-${String(i.id).padStart(8, '0')}`);
    expect([...ts].sort().reverse()).toEqual(ts);
    const gw = page.items.find((i) => i.action === 'network.gateways.update')!;
    expect(gw).toMatchObject({
      reason: 'Umstellung auf VRRP',
      actorUserId: staffUserId,
      actorLabel: 'Nina Netz',
      actorIsOperator: true,
      ip: '192.0.2.10',
      requestId: 'test-request',
      siteId: f.siteA.id,
      customerId: f.customerA.id,
    });
    const byKlara = page.items.find(
      (i) => i.action === 'address.update' && i.actorLabel === 'Klara Kunde',
    );
    expect(byKlara?.actorIsOperator).toBe(false);
  });

  it('filtert nach Objekt, Aktion (exakt und Präfix), Kunde, Standort, Akteur und Text', async () => {
    const sa = staffActor('superadmin');
    const search = (q: Omit<Parameters<typeof auditService.search>[1], 'limit'>) =>
      auditService.search(sa, { limit: 100, ...q }).then((p) => p.items);

    expect(actions(await search({ entityType: 'address', entityId: f.addressA.id }))).toEqual([
      'address.update',
      'address.update',
    ]);
    expect(await search({ action: 'network.update' })).toHaveLength(3);
    expect(actions(await search({ action: 'auth.*' })).sort()).toEqual([
      'auth.login.failure',
      'auth.login.success',
    ]);
    expect(await search({ customerId: f.customerB.id })).toHaveLength(2);
    expect(await search({ siteId: f.siteB.id })).toHaveLength(1);
    expect(await search({ actorUserId: staffUserId })).toHaveLength(9);
    expect(await search({ q: 'Bernd' })).toHaveLength(1);
    expect(await search({ q: '10.1.1.' })).toHaveLength(5);
    // LIKE-Platzhalter werden maskiert
    expect(await search({ q: '%' })).toHaveLength(0);
  });

  it('filtert nach Zeitraum', async () => {
    await getDb()
      .insert(auditLog)
      .values({
        ts: new Date('2020-01-15T12:00:00Z'),
        actorLabel: 'Alt',
        actorType: 'system',
        action: 'site.update',
        entityType: 'site',
        entityId: f.siteB.id,
        siteId: f.siteB.id,
      });
    const sa = staffActor('superadmin');
    const page = await auditService.search(sa, {
      limit: 50,
      from: '2020-01-01T00:00:00.000Z',
      to: '2020-02-01T00:00:00.000Z',
    });
    expect(actions(page.items)).toEqual(['site.update']);
    const newer = await auditService.search(sa, { limit: 50, from: '2021-01-01T00:00:00.000Z' });
    expect(actions(newer.items)).not.toContain('site.update');
  });

  it('Keyset-Paginierung ohne Lücken und Doppelte', async () => {
    const sa = staffActor('superadmin');
    const all = (await auditService.search(sa, { limit: 500 })).items.map((i) => i.id);
    const seen: number[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const page = await auditService.search(sa, { limit: 4, cursor });
      seen.push(...page.items.map((item) => item.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(all);
  });

  it('ungültiger Cursor oder ungültige Aktion ⇒ 400', async () => {
    const sa = staffActor('superadmin');
    await expect(auditService.search(sa, { limit: 5, cursor: 'xyz' })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(auditService.search(sa, { limit: 5, action: "x' OR 1=1" })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it('Standort-Scope: nur eigene Standorte und standortlose Einträge', async () => {
    const page = await auditService.search(staffActor('netadmin', { siteId: f.siteB.id }), {
      limit: 500,
    });
    expect(page.items.every((i) => i.siteId === null || i.siteId === f.siteB.id)).toBe(true);
    expect(page.items.some((i) => i.siteId === f.siteB.id)).toBe(true);
    expect(page.items.some((i) => i.siteId === f.siteA.id)).toBe(false);
  });
});

describe('history()', () => {
  it('Netz-Verlauf umfasst prefix- und network-Einträge', async () => {
    const page = await auditService.history(staffActor('operator'), 'network', f.netA.id, {
      limit: 50,
    });
    expect(actions(page.items)).toEqual([
      'network.gateways.update',
      'assignment.prefix.assign',
      'prefix.create',
    ]);
    expect(
      (await auditService.history(staffActor('operator'), 'prefix', f.netA.id, { limit: 50 }))
        .items,
    ).toHaveLength(3);
  });

  it('Container-Verlauf über prefix; network-Verlauf eines Containers ⇒ 404', async () => {
    await expect(
      auditService.history(staffActor('superadmin'), 'network', f.siteAContainer.id, { limit: 5 }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      auditService.history(staffActor('superadmin'), 'prefix', f.siteAContainer.id, { limit: 5 }),
    ).resolves.toEqual({ items: [], nextCursor: null });
  });

  it.each(MATRIX_ROLES)('Recht history.read je Rolle (Netz von Kunde A): %s', async (role) => {
    const actor = actorsForMatrix({ customerId: f.customerA.id })[role];
    await expect(
      auditService.history(actor, 'network', f.netA.id, { limit: 5 }),
    ).resolves.toHaveProperty('items');
  });

  it('nicht sichtbares Objekt ⇒ 404 (Mandant B, anderer Standort, unbekannte ID)', async () => {
    const customerB = customerActor('customer_admin', f.customerB.id);
    await expect(
      auditService.history(customerB, 'network', f.netA.id, { limit: 5 }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      auditService.history(customerB, 'address', f.addressA.id, { limit: 5 }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      auditService.history(customerB, 'customer', f.customerA.id, { limit: 5 }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      auditService.history(staffActor('operator', { siteId: f.siteB.id }), 'network', f.netA.id, {
        limit: 5,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      auditService.history(staffActor('superadmin'), 'network', 999_999, { limit: 5 }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      auditService.history(klara, 'site', f.siteA.id, { limit: 5 }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('Kundensicht: nur eigene Einträge, „Betreiber“, keine internen Felder', async () => {
    const page = await auditService.history(klara, 'network', f.netA.id, { limit: 50 });
    // prefix.create wurde ohne Mandant protokolliert ⇒ für Kunden unsichtbar
    expect(actions(page.items)).toEqual(['network.gateways.update', 'assignment.prefix.assign']);
    for (const item of page.items) auditCustomerDtoSchema.strict().parse(item);
    const gw = page.items[0]!;
    expect(gw.actorLabel).toBe('operator');
    expect(gw.actorIsOperator).toBe(true);
    expect(gw).not.toHaveProperty('reason');
    expect(gw).not.toHaveProperty('ip');
    expect(gw.diff).toEqual({
      gateways: [[{ address: '10.1.1.1' }], [{ address: '10.1.1.254' }]],
    });
    expect(page.items[1]!.diff).toBeNull();

    const address = await auditService.history(klara, 'address', f.addressA.id, { limit: 50 });
    expect(address.items.map((i) => [i.actorLabel, i.actorIsOperator, i.diff])).toEqual([
      ['operator', true, null],
      ['Klara Kunde', false, { hostname: ['alt.kunde-a.test', 'web.kunde-a.test'] }],
    ]);
    expect(JSON.stringify(address.items)).not.toMatch(/Firewall|staffLocked|internalNote/);
  });

  it('Kunde: geteiltes Netz ist sichtbar, der Verlauf aber nicht erlaubt (403)', async () => {
    await expect(
      auditService.history(klara, 'network', f.netShared.id, { limit: 5 }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('Kundenverlauf: Einträge zum Kunden und alle Einträge mit diesem Mandanten', async () => {
    const staff = await auditService.history(staffActor('readonly'), 'customer', f.customerA.id, {
      limit: 50,
    });
    expect(actions(staff.items)).toEqual([
      'auth.login.success',
      'customer.update',
      'address.update',
      'address.update',
      'network.gateways.update',
      'assignment.prefix.assign',
    ]);

    const own = await auditService.history(klara, 'customer', f.customerA.id, { limit: 50 });
    // Kunden sehen keine Session-/Auth-Einträge; Kunden-Stammdaten ohne Status/Notiz
    expect(actions(own.items)).not.toContain('auth.login.success');
    const update = own.items.find((i) => i.action === 'customer.update')!;
    expect(update.diff).toEqual({ name: ['Kunde A alt', 'Kunde A'] });

    // Paginierung über beide Teilabfragen
    const first = await auditService.history(staffActor('readonly'), 'customer', f.customerA.id, {
      limit: 4,
    });
    expect(first.items).toHaveLength(4);
    const second = await auditService.history(staffActor('readonly'), 'customer', f.customerA.id, {
      limit: 4,
      cursor: first.nextCursor!,
    });
    expect([...first.items, ...second.items].map((i) => i.id)).toEqual(
      staff.items.map((i) => i.id),
    );
    expect(second.nextCursor).toBeNull();
  });

  it('gelöschte Prefixe behalten ihren Verlauf (Betreiber)', async () => {
    await getDb()
      .update(prefixes)
      .set({ deletedAt: new Date() })
      .where(eq(prefixes.id, f.netSiteB.id));
    try {
      const page = await auditService.history(staffActor('netadmin'), 'network', f.netSiteB.id, {
        limit: 5,
      });
      expect(actions(page.items)).toEqual(['network.update']);
    } finally {
      await getDb().update(prefixes).set({ deletedAt: null }).where(eq(prefixes.id, f.netSiteB.id));
    }
  });

  it('Benutzer-Verlauf nur für Benutzerverwalter', async () => {
    await expect(
      auditService.history(staffActor('superadmin'), 'user', customerUserBId, { limit: 5 }),
    ).resolves.toMatchObject({ items: [{ action: 'user.update' }] });
    await expect(
      auditService.history(staffActor('operator'), 'user', customerUserBId, { limit: 5 }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      auditService.history(
        customerActor('customer_admin', f.customerB.id),
        'user',
        customerUserBId,
        {
          limit: 5,
        },
      ),
    ).resolves.toMatchObject({ items: [{ action: 'user.update', actorLabel: 'operator' }] });
    await expect(
      auditService.history(
        customerActor('customer_user', f.customerB.id),
        'user',
        customerUserBId,
        {
          limit: 5,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      auditService.history(
        customerActor('customer_admin', f.customerA.id),
        'user',
        customerUserBId,
        {
          limit: 5,
        },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('Standort- und VLAN-Verlauf für Betreiber', async () => {
    await expect(
      auditService.history(staffActor('readonly'), 'site', f.siteB.id, { limit: 5 }),
    ).resolves.toMatchObject({ items: [{ action: 'site.update' }] });
    await expect(
      auditService.history(staffActor('readonly'), 'vlan', f.vlanA.id, { limit: 5 }),
    ).resolves.toEqual({ items: [], nextCursor: null });
    await expect(
      auditService.history(staffActor('readonly', { siteId: f.siteB.id }), 'vlan', f.vlanA.id, {
        limit: 5,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('recent()', () => {
  it('Superadmin sieht alles, Operator nur IPAM-Objekte', async () => {
    const all = await auditService.recent(staffActor('superadmin'), 100);
    expect(actions(all)).toContain('auth.login.failure');
    const operator = await auditService.recent(staffActor('operator'), 100);
    expect(actions(operator)).not.toContain('auth.login.failure');
    expect(actions(operator)).not.toContain('user.update');
    expect(operator.length).toBeGreaterThan(0);
  });

  it('Kunde sieht nur eigene Einträge in Kundenform', async () => {
    const items = await auditService.recent(klara, 50);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) auditCustomerDtoSchema.strict().parse(item);
    expect(items.map((i) => i.entityLabel)).not.toContain(f.netB.cidr);
    expect(actions(items)).not.toContain('auth.login.success');
    const other = await auditService.recent(customerActor('customer_user', f.customerB.id), 50);
    expect(other.map((i) => i.entityLabel)).not.toContain(f.netA.cidr);
  });

  it('begrenzt die Anzahl', async () => {
    expect(await auditService.recent(staffActor('superadmin'), 2)).toHaveLength(2);
    expect(
      (await auditService.recent(staffActor('superadmin'), 10_000)).length,
    ).toBeLessThanOrEqual(100);
  });
});

describe('audit.record()', () => {
  it('bereinigt Secrets und verlangt eine Begründung für Gateway-Änderungen', async () => {
    await write(systemActor('test'), {
      action: 'auth.password.changed',
      entityType: 'user',
      entityId: staffUserId,
      diff: { passwordHash: ['a', 'b'], nested: { token: 'geheim', ok: 1 } },
    });
    const [row] = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'auth.password.changed'));
    expect(row!.diff).toEqual({ nested: { ok: 1 } });

    await expect(
      write(netadmin, {
        action: 'network.gateways.update',
        entityType: 'network',
        entityId: f.netA.id,
        reason: '   ',
      }),
    ).rejects.toThrow(/Begründung/);
    await expect(
      write(netadmin, { action: 'nope' as never, entityType: 'network', entityId: 1 }),
    ).rejects.toThrow(/unbekannte Aktion/);
  });
});
