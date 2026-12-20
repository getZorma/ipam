/** AP-04 – `customerService`: Status/Sperre, 2FA, Soft-Delete, Mandantentrennung, Matrix (Zeilen 18, 19, E2). */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCustomerInputSchema,
  customerCustomerDtoSchema,
  customerStaffDtoSchema,
} from '@/server/contracts';
import { ConflictError, ForbiddenError, NotFoundError } from '@/server/errors';
import { sessionService } from '@/server/auth/session-service';
import { assignmentService } from '@/server/services/assignment';
import { customerPatchSchema, customerService } from '@/server/services/customer';
import {
  type TenantFixture,
  createAddress,
  createCustomer,
  createNetwork,
  createTenantFixture,
  createUser,
  customerActor,
  staffActor,
} from '@tests/factories';
import { expectMatrix, lastAudit } from './helpers';

// Der Stub ist ein Proxy – spyOn greift nicht; B1 ist noch nicht gemergt.
vi.mock('@/server/auth/session-service', () => ({
  sessionService: { revokeAllForCustomer: vi.fn(async () => 0) },
}));

let f: TenantFixture;
const sa = staffActor('superadmin');
const revoke = vi.mocked(sessionService.revokeAllForCustomer);

beforeAll(async () => {
  f = await createTenantFixture();
});
beforeEach(() => revoke.mockClear());

const input = (over: Record<string, unknown> = {}) =>
  createCustomerInputSchema.parse({ customerNo: 'N-1', name: 'Neu GmbH', ...over });

describe('customerService – Anlegen, Ändern', () => {
  it('legt Kunden an (Standard: aktiv, ohne 2FA-Pflicht) und schreibt Audit', async () => {
    const c = await customerService.create(
      sa,
      input({ customerNo: 'N-100', internalNote: 'intern' }),
    );
    expect(customerStaffDtoSchema.strict().parse(c)).toMatchObject({
      status: 'active',
      require2fa: false,
      internalNote: 'intern',
      userCount: 0,
    });
    const entry = await lastAudit('customer', c.id, 'customer.create');
    expect(entry).toMatchObject({ customerId: c.id, entityLabel: 'N-100 – Neu GmbH' });
  });

  it('Kundennummer ist eindeutig; nach dem Löschen wieder vergebbar', async () => {
    const c = await customerService.create(sa, input({ customerNo: 'N-200' }));
    await expect(customerService.create(sa, input({ customerNo: 'N-200' }))).rejects.toMatchObject({
      code: 'duplicate',
      details: { field: 'customerNo' },
    });
    await customerService.remove(sa, c.id);
    const second = await customerService.create(
      sa,
      input({ customerNo: 'N-200', name: 'Zweiter' }),
    );
    await expect(customerService.restore(sa, c.id)).rejects.toMatchObject({ code: 'duplicate' });
    await customerService.remove(sa, second.id);
    expect((await customerService.restore(sa, c.id)).deletedAt).toBeNull();
  });

  it('Update ändert nur übergebene Felder (kein Zurücksetzen von status/require2fa)', async () => {
    const c = await customerService.create(
      sa,
      input({ customerNo: 'N-300', require2fa: true, status: 'active' }),
    );
    const patch = customerPatchSchema.parse({ name: 'Umbenannt' });
    expect(patch).toEqual({ name: 'Umbenannt' });
    const updated = await customerService.update(sa, c.id, patch);
    expect(updated).toMatchObject({ name: 'Umbenannt', require2fa: true, status: 'active' });
    expect((await lastAudit('customer', c.id, 'customer.update'))?.diff).toEqual({
      name: ['Neu GmbH', 'Umbenannt'],
    });
  });

  it('require2fa lässt sich setzen und zurücknehmen; Audit zeigt es', async () => {
    const c = await customerService.create(sa, input({ customerNo: 'N-301' }));
    await customerService.update(sa, c.id, { require2fa: true });
    expect((await lastAudit('customer', c.id, 'customer.update'))?.diff).toEqual({
      require2fa: [false, true],
    });
    expect((await customerService.update(sa, c.id, { require2fa: false })).require2fa).toBe(false);
  });

  it('Sperren (suspended) beendet alle Sessions des Kunden – nur beim Übergang', async () => {
    const c = await customerService.create(sa, input({ customerNo: 'N-400' }));
    await customerService.update(sa, c.id, { name: 'Anders' });
    expect(revoke).not.toHaveBeenCalled();

    const suspended = await customerService.update(sa, c.id, { status: 'suspended' });
    expect(suspended.status).toBe('suspended');
    expect(revoke).toHaveBeenCalledExactlyOnceWith(c.id);

    await customerService.update(sa, c.id, { status: 'suspended' });
    expect(revoke).toHaveBeenCalledTimes(1);

    const active = await customerService.update(sa, c.id, { status: 'active' });
    expect(active.status).toBe('active');
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it('ein Fehler beim Beenden der Sessions verwirft die Änderung nicht', async () => {
    const c = await customerService.create(sa, input({ customerNo: 'N-401' }));
    revoke.mockRejectedValueOnce(new Error('boom'));
    await expect(customerService.update(sa, c.id, { status: 'suspended' })).resolves.toMatchObject({
      status: 'suspended',
    });
  });
});

describe('customerService – Löschen und Wiederherstellen', () => {
  it('Löschen abgelehnt, solange Netze oder Einzel-IPs zugewiesen sind', async () => {
    await expect(customerService.remove(sa, f.customerA.id)).rejects.toMatchObject({
      code: 'assigned_to_customer',
      details: { blockedBy: { prefixes: expect.any(Number), addresses: 1 } },
    });

    const onlyAddress = await createCustomer();
    const net = await createNetwork('10.77.0.0/24');
    await createAddress(net.id, '10.77.0.5', { customerId: onlyAddress.id });
    await expect(customerService.remove(sa, onlyAddress.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it('Zuweisung über assignmentService verhindert das Löschen, Entziehen gibt es frei', async () => {
    const customer = await createCustomer();
    const net = await createNetwork('10.88.0.0/24');
    await assignmentService.assignPrefix(sa, net.id, { customerId: customer.id });
    await expect(customerService.remove(sa, customer.id)).rejects.toMatchObject({
      code: 'assigned_to_customer',
    });
    await assignmentService.releasePrefix(sa, net.id, {});
    await expect(customerService.remove(sa, customer.id)).resolves.toBeUndefined();
  });

  it('Soft-Delete, Papierkorb, Wiederherstellen; Sessions werden beendet', async () => {
    const c = await customerService.create(sa, input({ customerNo: 'N-500' }));
    await customerService.remove(sa, c.id);
    expect(revoke).toHaveBeenCalledWith(c.id);
    await expect(customerService.update(sa, c.id, { name: 'x' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const live = await customerService.list(sa, { limit: 500 });
    expect(live.items.map((i) => i.id)).not.toContain(c.id);
    const trash = await customerService.list(sa, { limit: 500, includeDeleted: true });
    expect(trash.items.map((i) => i.id)).toContain(c.id);
    expect(await lastAudit('customer', c.id, 'customer.delete')).toBeDefined();
    expect((await customerService.restore(sa, c.id)).deletedAt).toBeNull();
    await expect(customerService.restore(sa, c.id)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('list: Suche, Status-Filter, Kennzahlen, Keyset-Paginierung', async () => {
    for (const n of ['A', 'B', 'C'])
      await customerService.create(sa, input({ customerNo: `PG-${n}`, name: `Seite ${n}` }));
    const first = await customerService.list(sa, { q: 'Seite', limit: 2 });
    expect(first.items.map((c) => c.name)).toEqual(['Seite A', 'Seite B']);
    const second = await customerService.list(sa, {
      q: 'Seite',
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(second.items.map((c) => c.name)).toEqual(['Seite C']);
    expect(second.nextCursor).toBeNull();

    const user = await createUser({ customerId: f.customerA.id, type: 'customer' });
    expect(user.id).toBeGreaterThan(0);
    const a = (await customerService.list(sa, { q: 'Kunde A', limit: 10 })).items[0]!;
    expect(a).toMatchObject({ id: f.customerA.id, prefixCount: 2, addressCount: 1, userCount: 1 });
    expect(
      (await customerService.list(sa, { status: 'suspended', limit: 500 })).items.every(
        (c) => c.status === 'suspended',
      ),
    ).toBe(true);
  });
});

describe('customerService – Rechte (Matrix Zeilen 18, 19, E2)', () => {
  it('Zeile 18 – anlegen/ändern: Superadmin, Netzadmin, Operator', async () => {
    let n = 0;
    const create = await expectMatrix('customer.write', f.customerA.id, (actor) =>
      customerService.create(actor, input({ customerNo: `M18-${++n}` })),
    );
    expect(create.results).toEqual(create.expected);
    const update = await expectMatrix('customer.write', f.customerA.id, (actor) =>
      customerService.update(actor, f.customerB.id, { contactEmail: 'x@example.test' }),
    );
    // Kundenrollen: kein Zugriff auf fremden Kunden ⇒ 404 vor 403; Zeile bleibt „deny“
    expect(update.results).toMatchObject({
      superadmin: 'allowed',
      netadmin: 'allowed',
      operator: 'allowed',
      readonly: 'forbidden',
      customer_admin: 'forbidden',
      customer_user: 'forbidden',
    });
  });

  it('Zeile 19 – löschen/wiederherstellen: nur Superadmin und Netzadmin', async () => {
    const del = await expectMatrix('customer.delete', f.customerA.id, async (actor) => {
      const c = await customerService.create(
        sa,
        input({ customerNo: `M19-${Math.random().toString(36).slice(2, 8)}` }),
      );
      await customerService.remove(actor, c.id);
    });
    expect(del.results).toEqual(del.expected);
    expect(del.results).toMatchObject({
      superadmin: 'allowed',
      netadmin: 'allowed',
      operator: 'forbidden',
      readonly: 'forbidden',
    });
  });

  it('Zeile E2 – lesen: Betreiber alle, Kunde nur den eigenen (fremder ⇒ 404)', async () => {
    const own = await expectMatrix('customer.read', f.customerA.id, (actor) =>
      customerService.get(actor, f.customerA.id),
    );
    expect(own.results).toEqual(own.expected);
    const foreign = await expectMatrix('customer.read', f.customerA.id, (actor) =>
      customerService.get(actor, f.customerB.id),
    );
    expect(foreign.results).toMatchObject({
      superadmin: 'allowed',
      netadmin: 'allowed',
      operator: 'allowed',
      readonly: 'allowed',
      customer_admin: 'not_found',
      customer_user: 'not_found',
    });
  });

  it('Standort-Scope: liest Kunden, legt aber keine an und ändert keine (Entscheidung 5.1.2)', async () => {
    const op = staffActor('operator', { siteId: f.siteA.id });
    await expect(customerService.get(op, f.customerA.id)).resolves.toBeDefined();
    await expect(
      customerService.create(op, input({ customerNo: 'SCOPE-1' })),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(customerService.update(op, f.customerA.id, { name: 'x' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

describe('customerService – Kundenakteure', () => {
  it('sehen nur den eigenen Mandanten, ohne interne Felder', async () => {
    const ka = customerActor('customer_admin', f.customerA.id);
    const dto = await customerService.get(ka, f.customerA.id);
    expect(customerCustomerDtoSchema.strict().parse(dto)).toEqual({
      id: f.customerA.id,
      customerNo: f.customerA.customerNo,
      name: f.customerA.name,
    });
    expect(dto).not.toHaveProperty('internalNote');
    expect(dto).not.toHaveProperty('status');
    expect(dto).not.toHaveProperty('require2fa');
  });

  it('fremder Kunde ⇒ 404; Liste und Auswahl enthalten nur den eigenen', async () => {
    const kb = customerActor('customer_user', f.customerB.id);
    await expect(customerService.get(kb, f.customerA.id)).rejects.toBeInstanceOf(NotFoundError);
    const page = await customerService.list(kb, { limit: 100 });
    expect(page.items.map((c) => c.id)).toEqual([f.customerB.id]);
    for (const item of page.items) customerCustomerDtoSchema.strict().parse(item);
    expect((await customerService.listAll(kb)).map((c) => c.id)).toEqual([f.customerB.id]);
  });

  it('Reseller sieht alle betreuten Kunden', async () => {
    const reseller = customerActor('customer_admin', [f.customerA.id, f.customerB.id]);
    expect((await customerService.listAll(reseller)).map((c) => c.id).sort()).toEqual(
      [f.customerA.id, f.customerB.id].sort(),
    );
  });

  it('Kunden schreiben nie und sehen keinen Papierkorb', async () => {
    const ka = customerActor('customer_admin', f.customerA.id);
    await expect(customerService.update(ka, f.customerA.id, { name: 'x' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(customerService.remove(ka, f.customerA.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(customerService.create(ka, input({ customerNo: 'KX' }))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(
      customerService.list(ka, { limit: 10, includeDeleted: true }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('Kunden-DTOs aus update/list bleiben frei von internen Feldern auch bei gesperrtem Kunden', async () => {
    const c = await customerService.create(sa, input({ customerNo: 'N-900' }));
    await customerService.update(sa, c.id, { status: 'suspended' });
    const dto = await customerService.get(customerActor('customer_user', c.id), c.id);
    expect(Object.keys(dto).sort()).toEqual(['customerNo', 'id', 'name']);
  });
});
