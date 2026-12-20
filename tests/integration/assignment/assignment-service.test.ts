/**
 * AP-10: Zuweisungen Netz ↔ Kunde und Einzel-IP ↔ Kunde, effective_customer_id-Pflege,
 * assignment_history, Historienabfrage, Mandantentrennung, Matrix Zeilen 16/17.
 */
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '@/server/authz/types';
import {
  assignmentCustomerDtoSchema,
  assignmentStaffDtoSchema,
} from '@/server/contracts/assignments';
import { addressStaffDtoSchema } from '@/server/contracts/addresses';
import { prefixStaffDtoSchema } from '@/server/contracts/prefixes';
import { getDb } from '@/server/db/client';
import { assignmentHistory, auditLog, ipAddresses, prefixes } from '@/server/db/schema';
import {
  type AppError,
  ConflictError,
  ForbiddenError,
  GatewayProtectedError,
  NotFoundError,
} from '@/server/errors';
import { assignmentService } from '@/server/services/assignment';
import { auditService } from '@/server/services/audit';
import {
  MATRIX_ROLES,
  type TenantFixture,
  actorsForMatrix,
  createAddress,
  createContainer,
  createCustomer,
  createNetwork,
  createSite,
  createTenantFixture,
  createUser,
  customerActor,
  staffActor,
} from '@tests/factories';
import { expectCustomerVisibility } from './tenant-visibility';

/**
 * Jeder Test bekommt einen eigenen Baum (eigener /8 bzw. /32 je Test), damit Zuweisungen sich
 * nicht gegenseitig beeinflussen. Die Mandanten-Fixture wird einmal je Datei angelegt.
 */
let f: TenantFixture;
let n = 20;

interface Tree {
  site: Awaited<ReturnType<typeof createSite>>;
  root: Awaited<ReturnType<typeof createContainer>>;
  sub: Awaited<ReturnType<typeof createContainer>>;
  net1: Awaited<ReturnType<typeof createNetwork>>;
  net2: Awaited<ReturnType<typeof createNetwork>>;
  ip1: Awaited<ReturnType<typeof createAddress>>;
  ip2: Awaited<ReturnType<typeof createAddress>>;
}

/** `X.0.0.0/8` (standortlos) → `X.1.0.0/16` (Standort) → `X.1.1.0/24`, `X.1.2.0/24`. */
async function tree(): Promise<Tree> {
  const x = ++n;
  const site = await createSite();
  const root = await createContainer(`${x}.0.0.0/8`);
  const sub = await createContainer(`${x}.1.0.0/16`, { parentId: root.id, siteId: site.id });
  const net1 = await createNetwork(`${x}.1.1.0/24`, { parentId: sub.id, siteId: site.id });
  const net2 = await createNetwork(`${x}.1.2.0/24`, { parentId: sub.id, siteId: site.id });
  const ip1 = await createAddress(net1.id, `${x}.1.1.10`);
  const ip2 = await createAddress(net2.id, `${x}.1.2.10`);
  return { site, root, sub, net1, net2, ip1, ip2 };
}

const effective = async (id: number) =>
  (await getDb().select().from(prefixes).where(eq(prefixes.id, id)))[0]!.effectiveCustomerId;

const historyRows = (where: { prefixId?: number; addressId?: number }) =>
  getDb()
    .select()
    .from(assignmentHistory)
    .where(
      where.prefixId !== undefined
        ? eq(assignmentHistory.prefixId, where.prefixId)
        : eq(assignmentHistory.ipAddressId, where.addressId!),
    )
    .orderBy(assignmentHistory.id);

async function expectCode(
  promise: Promise<unknown>,
  type: abstract new (...args: never[]) => AppError,
  code?: string,
) {
  const error = (await promise.then(
    () => null,
    (e: unknown) => e,
  )) as AppError | null;
  expect(error, 'Fehler erwartet').toBeInstanceOf(type);
  if (code) expect(error!.code).toBe(code);
  return error!;
}

const sa = staffActor('superadmin');
let customerA: Awaited<ReturnType<typeof createCustomer>>;
let customerB: Awaited<ReturnType<typeof createCustomer>>;

beforeEach(async () => {
  if (!f) f = await createTenantFixture();
  customerA = await createCustomer({ name: 'Alpha GmbH' });
  customerB = await createCustomer({ name: 'Beta AG' });
});

describe('assignPrefix() / releasePrefix()', () => {
  it('setzt customer_id und effective_customer_id des Teilbaums; Kunde sieht sofort', async () => {
    const t = await tree();
    await expectCustomerVisibility(customerA.id, { prefixId: t.net1.id }, false);

    const dto = await assignmentService.assignPrefix(staffActor('operator'), t.sub.id, {
      customerId: customerA.id,
      note: 'Vertrag 1',
    });
    prefixStaffDtoSchema.strict().parse(dto);
    expect(dto.customer).toEqual({ id: customerA.id, label: 'Alpha GmbH' });
    expect(dto.effectiveCustomer).toEqual({ id: customerA.id, label: 'Alpha GmbH' });
    expect(dto.version).toBe(t.sub.version + 1);

    expect(await effective(t.sub.id)).toBe(customerA.id);
    expect(await effective(t.net1.id)).toBe(customerA.id);
    expect(await effective(t.net2.id)).toBe(customerA.id);
    expect(await effective(t.root.id)).toBeNull();
    await expectCustomerVisibility(customerA.id, { prefixId: t.net1.id }, true);
    await expectCustomerVisibility(customerA.id, { addressId: t.ip2.id }, true);
    await expectCustomerVisibility(customerB.id, { prefixId: t.net1.id }, false);

    const [open] = await historyRows({ prefixId: t.sub.id });
    expect(open).toMatchObject({
      customerId: customerA.id,
      targetType: 'prefix',
      rangeText: t.sub.cidr,
      releasedAt: null,
      note: 'Vertrag 1',
    });

    const released = await assignmentService.releasePrefix(staffActor('operator'), t.sub.id, {
      note: 'Kündigung',
    });
    expect(released.customer).toBeNull();
    expect(released.effectiveCustomer).toBeNull();
    expect(await effective(t.net1.id)).toBeNull();
    await expectCustomerVisibility(customerA.id, { prefixId: t.net1.id }, false);
    await expectCustomerVisibility(customerA.id, { addressId: t.ip2.id }, false);

    const [closed] = await historyRows({ prefixId: t.sub.id });
    expect(closed!.releasedAt).toBeInstanceOf(Date);
    expect(closed!.note).toBe('Vertrag 1 | Kündigung');
  });

  it('schreibt Audit-Einträge in derselben Transaktion; der Kunde sieht Zuweisung und Entzug', async () => {
    const t = await tree();
    const actor = staffActor('netadmin', { displayName: 'Nina' });
    await assignmentService.assignPrefix(actor, t.net1.id, { customerId: customerA.id });
    await assignmentService.releasePrefix(actor, t.net1.id, {});
    const rows = await getDb()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityType, 'network'), eq(auditLog.entityId, t.net1.id)))
      .orderBy(auditLog.id);
    expect(rows.map((r) => [r.action, r.customerId, r.siteId])).toEqual([
      ['assignment.prefix.assign', customerA.id, t.site.id],
      ['assignment.prefix.release', customerA.id, t.site.id],
    ]);
    expect(rows[0]!.diff).toMatchObject({ customerId: [null, customerA.id] });

    // Nach dem Entzug ist das Netz für den Kunden unsichtbar ⇒ 404; während der Zuweisung sichtbar.
    await expectCode(
      auditService.history(customerActor('customer_user', customerA.id), 'network', t.net1.id, {
        limit: 10,
      }),
      NotFoundError,
    );
    await assignmentService.assignPrefix(actor, t.net1.id, { customerId: customerA.id });
    const page = await auditService.history(
      customerActor('customer_user', customerA.id),
      'network',
      t.net1.id,
      { limit: 10 },
    );
    expect(page.items.map((i) => i.action)).toEqual([
      'assignment.prefix.assign',
      'assignment.prefix.release',
      'assignment.prefix.assign',
    ]);
    expect(page.items.every((i) => i.actorLabel === 'operator')).toBe(true);
  });

  it('gleiche Zuweisung erneut: keine Änderung, kein zweiter Historieneintrag', async () => {
    const t = await tree();
    await assignmentService.assignPrefix(sa, t.net1.id, { customerId: customerA.id });
    const again = await assignmentService.assignPrefix(sa, t.net1.id, { customerId: customerA.id });
    expect(again.version).toBe(t.net1.version + 1);
    expect(await historyRows({ prefixId: t.net1.id })).toHaveLength(1);
  });

  it('anderer Kunde am Objekt ⇒ 409 assigned_to_customer (erst entziehen)', async () => {
    const t = await tree();
    await assignmentService.assignPrefix(sa, t.net1.id, { customerId: customerA.id });
    await expectCode(
      assignmentService.assignPrefix(sa, t.net1.id, { customerId: customerB.id }),
      ConflictError,
      'assigned_to_customer',
    );
    expect(await effective(t.net1.id)).toBe(customerA.id);
  });

  it('verschachtelt an anderen Kunden ⇒ 409 nested_assignment (Vorfahr, Nachfahr, Einzel-IP)', async () => {
    const t = await tree();
    await assignmentService.assignPrefix(sa, t.net1.id, { customerId: customerA.id });

    // Nachfahr (net1 → A) blockiert die Zuweisung des Containers an B
    const down = await expectCode(
      assignmentService.assignPrefix(sa, t.sub.id, { customerId: customerB.id }),
      ConflictError,
      'nested_assignment',
    );
    expect(down.details).toEqual({
      conflicts: [{ type: 'prefix', id: t.net1.id, label: t.net1.cidr }],
    });

    // Vorfahr (sub → A) blockiert net2 → B
    await assignmentService.assignPrefix(sa, t.sub.id, { customerId: customerA.id });
    await expectCode(
      assignmentService.assignPrefix(sa, t.net2.id, { customerId: customerB.id }),
      ConflictError,
      'nested_assignment',
    );

    // Einzel-IP an B im Teilbaum blockiert die Zuweisung des Wurzel-Containers an A
    const t2 = await tree();
    await assignmentService.assignAddress(sa, t2.ip2.id, { customerId: customerB.id });
    const ipConflict = await expectCode(
      assignmentService.assignPrefix(sa, t2.root.id, { customerId: customerA.id }),
      ConflictError,
      'nested_assignment',
    );
    expect(ipConflict.details).toEqual({
      conflicts: [{ type: 'address', id: t2.ip2.id, label: t2.ip2.addressText }],
    });
    // Abgelehnt ⇒ nichts geschrieben
    expect(await effective(t2.root.id)).toBeNull();
    expect(await historyRows({ prefixId: t2.root.id })).toHaveLength(0);
  });

  it('verschachtelt beim selben Kunden erlaubt; Entzug außen lässt die innere Zuweisung bestehen', async () => {
    const t = await tree();
    await assignmentService.assignPrefix(sa, t.sub.id, { customerId: customerA.id });
    await assignmentService.assignPrefix(sa, t.net1.id, { customerId: customerA.id });
    await assignmentService.releasePrefix(sa, t.sub.id, {});
    expect(await effective(t.sub.id)).toBeNull();
    expect(await effective(t.net2.id)).toBeNull();
    expect(await effective(t.net1.id)).toBe(customerA.id);
    await expectCustomerVisibility(customerA.id, { prefixId: t.net1.id }, true);
    await expectCustomerVisibility(customerA.id, { prefixId: t.net2.id }, false);

    // Entzug innen: erbt wieder vom Vorfahren (hier: keiner)
    await assignmentService.assignPrefix(sa, t.root.id, { customerId: customerA.id });
    await assignmentService.releasePrefix(sa, t.net1.id, {});
    expect(await effective(t.net1.id)).toBe(customerA.id);
    await assignmentService.releasePrefix(sa, t.root.id, {});
    expect(await effective(t.net1.id)).toBeNull();
  });

  it('Entzug einer geerbten Zuweisung ⇒ 409; Entzug ohne Zuweisung ⇒ keine Änderung', async () => {
    const t = await tree();
    const untouched = await assignmentService.releasePrefix(sa, t.net1.id, {});
    expect(untouched.version).toBe(t.net1.version);
    await assignmentService.assignPrefix(sa, t.sub.id, { customerId: customerA.id });
    await expectCode(
      assignmentService.releasePrefix(sa, t.net1.id, {}),
      ConflictError,
      'nested_assignment',
    );
  });

  it('unbekannter oder gelöschter Kunde bzw. Prefix ⇒ 404', async () => {
    const t = await tree();
    const gone = await createCustomer({ deletedAt: new Date() });
    await expectCode(
      assignmentService.assignPrefix(sa, t.net1.id, { customerId: gone.id }),
      NotFoundError,
    );
    await expectCode(
      assignmentService.assignPrefix(sa, t.net1.id, { customerId: 9_999_999 }),
      NotFoundError,
    );
    await expectCode(
      assignmentService.assignPrefix(sa, 9_999_999, { customerId: customerA.id }),
      NotFoundError,
    );
    await getDb().update(prefixes).set({ deletedAt: new Date() }).where(eq(prefixes.id, t.net2.id));
    await expectCode(
      assignmentService.assignPrefix(sa, t.net2.id, { customerId: customerA.id }),
      NotFoundError,
    );
  });

  it('Standort-Scope: eigener Standort ja, fremder ⇒ 404, standortlos ⇒ 403', async () => {
    const t = await tree();
    const local = staffActor('operator', { siteId: t.site.id });
    await assignmentService.assignPrefix(local, t.net1.id, { customerId: customerA.id });
    await expectCode(
      assignmentService.assignPrefix(local, t.root.id, { customerId: customerA.id }),
      ForbiddenError,
    );
    await expectCode(
      assignmentService.assignPrefix(local, f.netSiteB.id, { customerId: customerA.id }),
      NotFoundError,
    );
  });

  it('IPv6: Teilbaum über Bereichs-Update', async () => {
    const root = await createContainer(`2001:db8:${++n}::/48`);
    const child = await createNetwork(`2001:db8:${n}:1::/64`, { parentId: root.id });
    await assignmentService.assignPrefix(sa, root.id, { customerId: customerB.id });
    expect(await effective(child.id)).toBe(customerB.id);
    // anderer Familien-Baum mit gleichem Byte-Muster bleibt unberührt
    expect(await effective(f.root4.id)).toBeNull();
  });

  it('parallele Zuweisungen desselben Netzes an zwei Kunden: genau eine gewinnt', async () => {
    const t = await tree();
    const results = await Promise.allSettled([
      assignmentService.assignPrefix(sa, t.net1.id, { customerId: customerA.id }),
      assignmentService.assignPrefix(sa, t.net1.id, { customerId: customerB.id }),
      assignmentService.assignPrefix(sa, t.sub.id, { customerId: customerB.id }),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of results) {
      if (r.status === 'rejected') expect((r.reason as AppError).status).toBe(409);
    }
    const rows = await historyRows({ prefixId: t.net1.id });
    expect(rows.length).toBeLessThanOrEqual(1);
    // Konsistenz: kein Netz im Teilbaum gehört einem anderen Kunden als der Container
    const sub = (await getDb().select().from(prefixes).where(eq(prefixes.id, t.sub.id)))[0]!;
    if (sub.customerId !== null) {
      expect(await effective(t.net1.id)).toBe(sub.customerId);
    }
  });
});

describe('assignAddress() / releaseAddress()', () => {
  it('weist eine Einzel-IP im geteilten Netz zu und entzieht sie wieder', async () => {
    const t = await tree();
    await expectCustomerVisibility(customerA.id, { addressId: t.ip1.id }, false);
    const dto = await assignmentService.assignAddress(staffActor('operator'), t.ip1.id, {
      customerId: customerA.id,
    });
    addressStaffDtoSchema.strict().parse(dto);
    expect(dto).toMatchObject({
      assigned: true,
      customer: { id: customerA.id, label: 'Alpha GmbH' },
      networkCidr: t.net1.cidr,
      locked: false,
    });
    await expectCustomerVisibility(customerA.id, { addressId: t.ip1.id }, true);
    // geteiltes Netz: der Kunde sieht das Netz (CIDR, Gateways), aber nicht die anderen Adressen
    await expectCustomerVisibility(customerA.id, { prefixId: t.net1.id }, true);

    const [open] = await historyRows({ addressId: t.ip1.id });
    expect(open).toMatchObject({
      targetType: 'address',
      rangeText: t.ip1.addressText,
      customerId: customerA.id,
      releasedAt: null,
    });
    expect(open!.start).toEqual(open!.end);

    const released = await assignmentService.releaseAddress(staffActor('operator'), t.ip1.id, {});
    expect(released.assigned).toBe(false);
    await expectCustomerVisibility(customerA.id, { addressId: t.ip1.id }, false);
    expect((await historyRows({ addressId: t.ip1.id }))[0]!.releasedAt).toBeInstanceOf(Date);

    const actions = await getDb()
      .select({ action: auditLog.action, customerId: auditLog.customerId })
      .from(auditLog)
      .where(and(eq(auditLog.entityType, 'address'), eq(auditLog.entityId, t.ip1.id)))
      .orderBy(auditLog.id);
    expect(actions).toEqual([
      { action: 'assignment.address.assign', customerId: customerA.id },
      { action: 'assignment.address.release', customerId: customerA.id },
    ]);
  });

  it.each(['superadmin', 'netadmin', 'operator'] as const)(
    'Gateway-Adressen nie zuweisbar – auch nicht für %s (409 gateway_protected)',
    async (role) => {
      await expectCode(
        assignmentService.assignAddress(staffActor(role), f.gatewayShared.addressId, {
          customerId: f.customerA.id,
        }),
        GatewayProtectedError,
        'gateway_protected',
      );
      await expectCode(
        assignmentService.releaseAddress(staffActor(role), f.gatewayShared.addressId, {}),
        GatewayProtectedError,
        'gateway_protected',
      );
    },
  );

  it('nur in Netzen ohne anderen Kunden', async () => {
    const t = await tree();
    await assignmentService.assignPrefix(sa, t.net1.id, { customerId: customerB.id });
    await expectCode(
      assignmentService.assignAddress(sa, t.ip1.id, { customerId: customerA.id }),
      ConflictError,
      'nested_assignment',
    );
    // Netz gehört demselben Kunden: erlaubt (bleibt nach Entzug des Netzes bestehen)
    await assignmentService.assignAddress(sa, t.ip1.id, { customerId: customerB.id });
    await assignmentService.releasePrefix(sa, t.net1.id, {});
    await expectCustomerVisibility(customerB.id, { addressId: t.ip1.id }, true);
  });

  it('schon einem anderen Kunden zugewiesen ⇒ 409 assigned_to_customer; Entzug ohne Zuweisung ⇒ keine Änderung', async () => {
    const t = await tree();
    const untouched = await assignmentService.releaseAddress(sa, t.ip1.id, {});
    expect(untouched.version).toBe(t.ip1.version);
    await assignmentService.assignAddress(sa, t.ip1.id, { customerId: customerA.id });
    await expectCode(
      assignmentService.assignAddress(sa, t.ip1.id, { customerId: customerB.id }),
      ConflictError,
      'assigned_to_customer',
    );
    await assignmentService.assignAddress(sa, t.ip1.id, { customerId: customerA.id });
    expect(await historyRows({ addressId: t.ip1.id })).toHaveLength(1);
  });
});

describe('Rechte je Rolle (Matrix Zeilen 16/17, Operator darf zuweisen)', () => {
  it.each(MATRIX_ROLES)('assignment.prefix: %s', async (role) => {
    const t = await tree();
    // Kundenrollen beim Kunden, dem das Netz gehört – sichtbar, aber nicht erlaubt (403)
    await assignmentService.assignPrefix(sa, t.net2.id, { customerId: customerA.id });
    const actor = actorsForMatrix({ customerId: customerA.id })[role];
    const allowed = ['superadmin', 'netadmin', 'operator'].includes(role);
    const target = role.startsWith('customer') ? t.net2.id : t.net1.id;
    if (allowed) {
      await assignmentService.assignPrefix(actor, t.net1.id, { customerId: customerB.id });
      await assignmentService.releasePrefix(actor, t.net1.id, {});
    } else {
      await expectCode(
        assignmentService.assignPrefix(actor, target, { customerId: customerB.id }),
        ForbiddenError,
      );
      await expectCode(assignmentService.releasePrefix(actor, target, {}), ForbiddenError);
    }
  });

  it.each(MATRIX_ROLES)('assignment.address: %s', async (role) => {
    const t = await tree();
    await assignmentService.assignPrefix(sa, t.net2.id, { customerId: customerA.id });
    const actor = actorsForMatrix({ customerId: customerA.id })[role];
    const allowed = ['superadmin', 'netadmin', 'operator'].includes(role);
    const target = role.startsWith('customer') ? t.ip2.id : t.ip1.id;
    if (allowed) {
      await assignmentService.assignAddress(actor, t.ip1.id, { customerId: customerB.id });
      await assignmentService.releaseAddress(actor, t.ip1.id, {});
    } else {
      await expectCode(
        assignmentService.assignAddress(actor, target, { customerId: customerB.id }),
        ForbiddenError,
      );
      await expectCode(assignmentService.releaseAddress(actor, target, {}), ForbiddenError);
    }
  });

  it('Mandantentrennung: Kunde B gegen Objekte von Kunde A ⇒ 404', async () => {
    const actor = customerActor('customer_admin', f.customerB.id);
    await expectCode(
      assignmentService.assignPrefix(actor, f.netA.id, { customerId: f.customerB.id }),
      NotFoundError,
    );
    await expectCode(assignmentService.releasePrefix(actor, f.netA.id, {}), NotFoundError);
    await expectCode(
      assignmentService.assignAddress(actor, f.addressA.id, { customerId: f.customerB.id }),
      NotFoundError,
    );
    await expectCode(assignmentService.releaseAddress(actor, f.sharedA.id, {}), NotFoundError);
    await expectCode(
      assignmentService.listForCustomer(actor, f.customerA.id, { limit: 10 }),
      NotFoundError,
    );
  });

  it('API-Token nur lesend ⇒ 403', async () => {
    const t = await tree();
    const token: Actor = {
      ...staffActor('superadmin'),
      authMethod: 'api_token',
      readOnlyToken: true,
    };
    await expectCode(
      assignmentService.assignPrefix(token, t.net1.id, { customerId: customerA.id }),
      ForbiddenError,
    );
  });
});

describe('listForCustomer()', () => {
  it('Betreiber: alle Zuweisungen mit Referenzen; Kunde: eigene in Kundenform', async () => {
    const t = await tree();
    const user = await createUser({ displayName: 'Otto Operator' });
    const operator = staffActor('operator', { userId: user.id });
    await assignmentService.assignPrefix(operator, t.net1.id, {
      customerId: customerA.id,
      note: 'intern',
    });
    await assignmentService.assignAddress(operator, t.ip2.id, { customerId: customerA.id });
    await assignmentService.releaseAddress(operator, t.ip2.id, {});

    const staff = await assignmentService.listForCustomer(staffActor('readonly'), customerA.id, {
      limit: 50,
    });
    expect(staff.items).toHaveLength(2);
    for (const item of staff.items) assignmentStaffDtoSchema.strict().parse(item);
    const [addr, net] = staff.items;
    expect(addr).toMatchObject({
      targetType: 'address',
      range: t.ip2.addressText,
      addressId: t.ip2.id,
      assignedBy: { id: user.id, label: 'Otto Operator' },
      releasedBy: { id: user.id, label: 'Otto Operator' },
    });
    expect(net).toMatchObject({
      targetType: 'prefix',
      range: t.net1.cidr,
      prefixId: t.net1.id,
      customer: { id: customerA.id, label: 'Alpha GmbH' },
      releasedAt: null,
      note: 'intern',
    });

    const own = await assignmentService.listForCustomer(
      customerActor('customer_user', customerA.id),
      customerA.id,
      { limit: 50 },
    );
    for (const item of own.items) assignmentCustomerDtoSchema.strict().parse(item);
    // beendete Zuweisung: kein Verweis mehr auf das Objekt
    expect(
      own.items.map((i) => [i.targetType, i.prefixId, i.addressId, i.releasedAt === null]),
    ).toEqual([
      ['address', null, null, false],
      ['prefix', t.net1.id, null, true],
    ]);
  });

  it('Filter und Keyset-Paginierung', async () => {
    const t = await tree();
    await assignmentService.assignPrefix(sa, t.net1.id, { customerId: customerB.id });
    await assignmentService.assignPrefix(sa, t.net2.id, { customerId: customerB.id });
    await assignmentService.assignAddress(sa, f.sharedInternal.id, { customerId: customerB.id });
    await assignmentService.releaseAddress(sa, f.sharedInternal.id, {});

    const list = (q: {
      targetType?: 'prefix' | 'address';
      active?: boolean;
      cursor?: string;
      limit?: number;
    }) => assignmentService.listForCustomer(sa, customerB.id, { limit: 50, ...q });
    expect((await list({ targetType: 'address' })).items).toHaveLength(1);
    expect((await list({ active: true })).items).toHaveLength(2);
    expect((await list({ active: false })).items).toHaveLength(1);

    const first = await list({ limit: 2 });
    const second = await list({ limit: 2, cursor: first.nextCursor! });
    expect(first.items).toHaveLength(2);
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.items, ...second.items].map((i) => i.id)).size).toBe(3);
  });

  it('Kunde sieht Zuweisungen fremder Kunden nicht; Betreiber sieht gelöschte Kunden', async () => {
    await expectCode(
      assignmentService.listForCustomer(
        customerActor('customer_user', customerA.id),
        customerB.id,
        {
          limit: 5,
        },
      ),
      NotFoundError,
    );
    const gone = await createCustomer({ deletedAt: new Date() });
    await expect(assignmentService.listForCustomer(sa, gone.id, { limit: 5 })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
  });
});

describe('history(): Wem gehörte Adresse X am Datum Y?', () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 15));

  it('liefert den Kunden zum Zeitpunkt – auch nach Löschung des Objekts', async () => {
    const t = await tree();
    const ip = `${n}.1.1.77`;

    const t0 = new Date();
    await tick();
    await assignmentService.assignPrefix(sa, t.sub.id, { customerId: customerA.id });
    await tick();
    const t1 = new Date();
    await tick();
    await assignmentService.releasePrefix(sa, t.sub.id, {});
    await tick();
    const t2 = new Date();
    await tick();
    await assignmentService.assignPrefix(sa, t.net1.id, { customerId: customerB.id });
    const a77 = await createAddress(t.net1.id, ip);
    await assignmentService.releasePrefix(sa, t.net1.id, {});
    await assignmentService.assignAddress(sa, a77.id, { customerId: customerB.id });
    await tick();
    const t3 = new Date();

    const at = (date: Date) =>
      assignmentService
        .history(staffActor('readonly'), { ip, at: date.toISOString() })
        .then((rows) => rows.map((r) => [r.customer.id, r.targetType, r.range]));

    expect(await at(t0)).toEqual([]);
    expect(await at(t1)).toEqual([[customerA.id, 'prefix', t.sub.cidr]]);
    expect(await at(t2)).toEqual([]);
    expect(await at(t3)).toEqual([[customerB.id, 'address', ip]]);

    const all = await assignmentService.history(staffActor('readonly'), { ip });
    expect(all.map((r) => [r.customer.id, r.range])).toEqual([
      [customerB.id, ip],
      [customerB.id, t.net1.cidr],
      [customerA.id, t.sub.cidr],
    ]);
    for (const row of all) assignmentStaffDtoSchema.strict().parse(row);
    // Andere Adressen im selben Netz sind nicht betroffen
    expect(
      (await assignmentService.history(sa, { ip: `${n}.1.1.78` })).map((r) => r.range),
    ).toEqual([t.net1.cidr, t.sub.cidr]);

    // Objekt gelöscht: Adresse hart gelöscht, Netz im Papierkorb – Historie bleibt auswertbar
    await getDb().delete(ipAddresses).where(eq(ipAddresses.id, a77.id));
    await getDb().update(prefixes).set({ deletedAt: new Date() }).where(eq(prefixes.id, t.net1.id));
    const after = await assignmentService.history(staffActor('readonly'), {
      ip,
      at: t3.toISOString(),
    });
    expect(after.map((r) => [r.customer.id, r.addressId])).toEqual([[customerB.id, null]]);
  });

  it('nur Betreiber mit audit.read; Standort-Scope nur für eigene Standorte', async () => {
    const t = await tree();
    await assignmentService.assignPrefix(sa, t.net1.id, { customerId: customerA.id });
    const ip = `${n}.1.1.5`;
    await expectCode(assignmentService.history(staffActor('operator'), { ip }), ForbiddenError);
    await expectCode(
      assignmentService.history(customerActor('customer_admin', customerA.id), { ip }),
      ForbiddenError,
    );
    expect(
      await assignmentService.history(staffActor('netadmin', { siteId: t.site.id }), { ip }),
    ).toHaveLength(1);
    expect(
      await assignmentService.history(staffActor('netadmin', { siteId: f.siteB.id }), { ip }),
    ).toEqual([]);
  });

  it('IPv6-Adressen', async () => {
    const root = await createContainer(`2001:db8:${++n}::/48`);
    await assignmentService.assignPrefix(sa, root.id, { customerId: customerA.id });
    const rows = await assignmentService.history(sa, { ip: `2001:db8:${n}:ffff::1` });
    expect(rows.map((r) => r.range)).toEqual([root.cidr]);
    expect(await assignmentService.history(sa, { ip: `2001:db8:${n + 1000}::1` })).toEqual([]);
  });
});
