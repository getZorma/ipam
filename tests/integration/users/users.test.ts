/**
 * AP-06 – `userService`: Anlegen, Rollen/Scopes, Kombinationsregeln, letzter lokaler
 * Superadmin, Entra-Rollen, Mandantentrennung, Matrix (Zeilen 20 und 21), Sessions, Audit.
 */
import { and, eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountService } from '@/server/auth/account-service';
import { sessionService } from '@/server/auth/session-service';
import { userCustomerDtoSchema, userStaffDtoSchema } from '@/server/contracts';
import { getDb } from '@/server/db/client';
import { roleAssignments, users } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/errors';
import { userService } from '@/server/services/user';
import {
  type TenantFixture,
  assignRole,
  createCustomer,
  createSite,
  createTenantFixture,
  createUser,
  customerActor,
  staffActor,
} from '@tests/factories';
import { expectMatrix, lastAudit } from '../stammdaten/helpers';

// Die Auth-Dienste (AP-B1, AP-B3) sind Stubs und noch nicht gemergt.
vi.mock('@/server/auth/session-service', () => ({
  sessionService: { revokeAllForUser: vi.fn(async () => 0) },
}));
vi.mock('@/server/auth/account-service', () => ({
  accountService: {
    createInvite: vi.fn(async (userId: number) => ({
      mailed: false,
      inviteLink: `https://ipam.test/invite/token-${userId}`,
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
    })),
  },
}));

const revoke = vi.mocked(sessionService.revokeAllForUser);
const createInvite = vi.mocked(accountService.createInvite);

let f: TenantFixture;
const sa = staffActor('superadmin');
const na = staffActor('netadmin');

beforeAll(async () => {
  f = await createTenantFixture();
});
beforeEach(() => {
  revoke.mockClear();
  createInvite.mockClear();
});

let counter = 0;
const email = (prefix = 'u') => `${prefix}${++counter}@example.test`;

/** Lokaler Superadmin: aktiv, mit Passwort, manuell vergebene Rolle. */
async function localSuperadmin() {
  const user = await createUser({
    type: 'staff',
    passwordHash: '$argon2id$test',
    status: 'active',
  });
  await assignRole(user.id, 'superadmin');
  return user;
}

async function rolesOf(userId: number) {
  return getDb().select().from(roleAssignments).where(eq(roleAssignments.userId, userId));
}

const staffInput = (over: Record<string, unknown> = {}) => ({
  type: 'staff' as const,
  customerId: null,
  email: email('staff'),
  displayName: 'Neuer Betreiber',
  username: null,
  locale: 'de' as const,
  roles: [] as { role: never; scope: never }[],
  sendInvite: true,
  entraLinkPending: false,
  ...over,
});

describe('Anlegen', () => {
  it('Betreiberkonto mit Standort-Rolle: Einladung, Rollen, Audit', async () => {
    const input = staffInput({
      roles: [{ role: 'netadmin', scope: { type: 'site', siteId: f.siteA.id } }],
    });
    const result = await userService.create(sa, input as never);
    expect(userStaffDtoSchema.parse(result.user)).toMatchObject({
      status: 'invited',
      type: 'staff',
      customer: null,
      hasPassword: false,
    });
    expect(result.user.roles).toEqual([
      {
        role: 'netadmin',
        scope: { type: 'site', siteId: f.siteA.id },
        scopeLabel: 'FRA1',
        source: 'manual',
      },
    ]);
    expect(result.inviteLink).toBe(`https://ipam.test/invite/token-${result.user.id}`);
    expect(createInvite).toHaveBeenCalledWith(result.user.id, sa.userId);
    const entry = await lastAudit('user', result.user.id, 'user.create');
    expect(entry?.diff).toMatchObject({ created: { email: input.email, type: 'staff' } });
    expect(JSON.stringify(entry?.diff)).not.toContain('passwordHash');
  });

  it('ohne Einladung kein Link', async () => {
    const result = await userService.create(sa, staffInput({ sendInvite: false }) as never);
    expect(result.inviteLink).toBeNull();
    expect(createInvite).not.toHaveBeenCalled();
  });

  it('Kundenbenutzer über Betreiber: Heimat-Mandant und Kundenrolle', async () => {
    const result = await userService.create(sa, {
      ...staffInput({ type: 'customer', customerId: f.customerA.id }),
      roles: [{ role: 'customer_admin', scope: { type: 'customer', customerId: f.customerA.id } }],
    } as never);
    expect(result.user).toMatchObject({
      type: 'customer',
      customer: { id: f.customerA.id, label: 'Kunde A' },
    });
    expect((await lastAudit('user', result.user.id, 'user.create'))?.customerId).toBe(
      f.customerA.id,
    );
  });

  it('verletzte Kombinationsregeln ⇒ 409 invalid_role_scope', async () => {
    const bad = (type: 'staff' | 'customer', role: string, scope: object) =>
      userService.create(sa, {
        ...staffInput({ type, customerId: type === 'customer' ? f.customerA.id : null }),
        roles: [{ role, scope }],
      } as never);
    await expect(
      bad('staff', 'superadmin', { type: 'site', siteId: f.siteA.id }),
    ).rejects.toMatchObject({ code: 'invalid_role_scope' });
    await expect(
      bad('staff', 'operator', { type: 'customer', customerId: f.customerA.id }),
    ).rejects.toMatchObject({ code: 'invalid_role_scope' });
    await expect(bad('staff', 'customer_admin', { type: 'global' })).rejects.toMatchObject({
      code: 'invalid_role_scope',
    });
    await expect(
      bad('customer', 'netadmin', { type: 'customer', customerId: f.customerA.id }),
    ).rejects.toMatchObject({ code: 'invalid_role_scope' });
    await expect(bad('customer', 'readonly', { type: 'global' })).rejects.toMatchObject({
      code: 'invalid_role_scope',
    });
    // zulässig: readonly mit Standort-/globalem Scope für Betreiber, mit Kunden-Scope für Kunden
    await expect(bad('staff', 'readonly', { type: 'global' })).resolves.toBeDefined();
    await expect(
      bad('customer', 'readonly', { type: 'customer', customerId: f.customerB.id }),
    ).resolves.toBeDefined();
  });

  it('Standort oder Kunde der Rolle müssen existieren', async () => {
    const gone = await createSite({ deletedAt: new Date() });
    await expect(
      userService.create(sa, {
        ...staffInput(),
        roles: [{ role: 'operator', scope: { type: 'site', siteId: gone.id } }],
      } as never),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      userService.create(sa, {
        ...staffInput({ type: 'customer', customerId: 999_999 }),
      } as never),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('doppelte E-Mail bzw. Benutzername ⇒ duplicate mit Feldname', async () => {
    const first = await userService.create(sa, staffInput({ username: 'dupe.user' }) as never);
    await expect(
      userService.create(sa, staffInput({ email: first.user.email }) as never),
    ).rejects.toMatchObject({ code: 'duplicate', details: { field: 'email' } });
    await expect(
      userService.create(sa, staffInput({ username: 'dupe.user' }) as never),
    ).rejects.toMatchObject({ code: 'duplicate', details: { field: 'username' } });
  });

  it('scheitert die Einladung, bleibt das Konto bestehen und der Fehler benennt es', async () => {
    createInvite.mockRejectedValueOnce(new Error('smtp down'));
    const input = staffInput();
    await expect(userService.create(sa, input as never)).rejects.toMatchObject({
      code: 'upstream_unavailable',
      details: { userCreated: true },
    });
    const [row] = await getDb().select().from(users).where(eq(users.email, input.email));
    expect(row?.status).toBe('invited');
  });
});

describe('Rechte – Matrix Zeilen 20 und 21', () => {
  it('Zeile 21 – Betreiberkonten: nur Superadmin', async () => {
    const { results, expected } = await expectMatrix('user.manage', f.customerA.id, (actor) =>
      userService.create(actor, staffInput({ sendInvite: false }) as never),
    );
    expect(results).toEqual(expected);
    expect(results).toMatchObject({
      superadmin: 'allowed',
      netadmin: 'forbidden',
      operator: 'forbidden',
    });
  });

  it('Zeile 20 – Kundenbenutzer (Portal-Funktion): Superadmin, Netzadmin, Kunde-Admin', async () => {
    const { results, expected } = await expectMatrix(
      'customer_user.manage',
      f.customerA.id,
      (actor) =>
        userService.createCustomerUser(actor, {
          customerId: f.customerA.id,
          email: email('portal'),
          displayName: 'Portal',
          role: 'customer_user',
          locale: 'de',
        }),
    );
    expect(results).toEqual(expected);
    expect(results).toMatchObject({
      superadmin: 'allowed',
      netadmin: 'allowed',
      operator: 'forbidden',
      readonly: 'forbidden',
      customer_admin: 'allowed',
      customer_user: 'forbidden',
    });
  });

  it('Operator verwaltet keine Benutzer – weder lesen noch ändern', async () => {
    const op = staffActor('operator');
    const target = await createUser({ type: 'customer', customerId: f.customerA.id });
    await expect(userService.list(op, { limit: 10 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(userService.get(op, target.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(userService.update(op, target.id, { displayName: 'x' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(userService.setRoles(op, target.id, { roles: [] })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(userService.remove(op, target.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      userService.listCustomerUsers(op, f.customerA.id, { limit: 10 }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('Netzadmin sieht und verwaltet nur Kundenbenutzer; Betreiberkonten sind für ihn unsichtbar', async () => {
    const staff = await createUser({ type: 'staff' });
    const customerUser = await createUser({ type: 'customer', customerId: f.customerA.id });
    const page = await userService.list(na, { limit: 500 });
    expect(page.items.map((u) => u.id)).toContain(customerUser.id);
    expect(page.items.every((u) => u.type === 'customer')).toBe(true);
    await expect(userService.get(na, staff.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(userService.setRoles(na, staff.id, { roles: [] })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      userService.setRoles(na, customerUser.id, {
        roles: [{ role: 'customer_user', scope: { type: 'customer', customerId: f.customerA.id } }],
      }),
    ).resolves.toBeDefined();
    // Netzadmin kann keine Betreiberrolle an einen Kundenbenutzer vergeben
    await expect(
      userService.setRoles(na, customerUser.id, {
        roles: [{ role: 'netadmin', scope: { type: 'global' } }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_role_scope' });
  });

  it('Netzadmin mit Standort-Scope verwaltet keine Benutzer (Kunden sind standortlos)', async () => {
    const naSite = staffActor('netadmin', { siteId: f.siteA.id });
    const customerUser = await createUser({ type: 'customer', customerId: f.customerA.id });
    expect((await userService.list(naSite, { limit: 50 })).items).toEqual([]);
    await expect(userService.get(naSite, customerUser.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      userService.createCustomerUser(naSite, {
        customerId: f.customerA.id,
        email: email(),
        displayName: 'x',
        role: 'readonly',
        locale: 'de',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('API-Token darf keine Benutzer verwalten (Zeile 20/21 sind tokenForbidden)', async () => {
    const { asApiToken } = await import('@tests/factories');
    const token = asApiToken(staffActor('superadmin'));
    await expect(userService.create(token, staffInput() as never)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

describe('Kunde-Admin im Portal', () => {
  let kaA: ReturnType<typeof customerActor>;
  let kbA: ReturnType<typeof customerActor>;
  let userA: Awaited<ReturnType<typeof createUser>>;
  let userB: Awaited<ReturnType<typeof createUser>>;

  beforeAll(async () => {
    kaA = customerActor('customer_admin', f.customerA.id);
    kbA = customerActor('customer_user', f.customerA.id);
    userA = await createUser({ type: 'customer', customerId: f.customerA.id });
    await assignRole(userA.id, 'customer_user', { customerId: f.customerA.id });
    userB = await createUser({ type: 'customer', customerId: f.customerB.id });
    await assignRole(userB.id, 'customer_user', { customerId: f.customerB.id });
  });

  it('sieht nur Benutzer des eigenen Kunden – im Kunden-DTO ohne Betreiberfelder', async () => {
    const page = await userService.listCustomerUsers(kaA, f.customerA.id, { limit: 100 });
    expect(page.items.map((u) => u.id)).toContain(userA.id);
    expect(page.items.map((u) => u.id)).not.toContain(userB.id);
    for (const item of page.items) {
      userCustomerDtoSchema.strict().parse(item);
      expect(item).not.toHaveProperty('type');
      expect(item).not.toHaveProperty('identities');
    }
  });

  it('fremder Kunde ⇒ 404 in allen Portal-Funktionen', async () => {
    await expect(
      userService.listCustomerUsers(kaA, f.customerB.id, { limit: 10 }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      userService.createCustomerUser(kaA, {
        customerId: f.customerB.id,
        email: email(),
        displayName: 'x',
        role: 'readonly',
        locale: 'de',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      userService.setCustomerUserRole(kaA, userB.id, { role: 'readonly' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      userService.setCustomerUserRole(kaA, userB.id, {
        customerId: f.customerB.id,
        role: 'readonly',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      userService.setCustomerUserStatus(kaA, userB.id, 'disabled'),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(userService.remove(kaA, userB.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('legt Benutzer an – nur mit Kundenrollen KA/KB/RO beim eigenen Kunden', async () => {
    const result = await userService.createCustomerUser(kaA, {
      email: email('portal'),
      displayName: 'Neu im Portal',
      role: 'readonly',
      locale: 'en',
    });
    expect(result.user).toMatchObject({ status: 'invited' });
    userCustomerDtoSchema.strict().parse(result.user);
    expect(result.user.roles).toEqual([
      {
        role: 'readonly',
        scope: { type: 'customer', customerId: f.customerA.id },
        scopeLabel: 'Kunde A',
        source: 'manual',
      },
    ]);
    const [row] = await getDb().select().from(users).where(eq(users.id, result.user.id));
    expect(row).toMatchObject({ type: 'customer', customerId: f.customerA.id, locale: 'en' });

    // Betreiberrollen lassen sich nicht vergeben – weder per Portal-Funktion …
    for (const role of ['superadmin', 'netadmin', 'operator'] as const) {
      await expect(
        userService.createCustomerUser(kaA, {
          email: email(),
          displayName: 'x',
          role: role as never,
          locale: 'de',
        }),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        userService.setCustomerUserRole(kaA, userA.id, { role: role as never }),
      ).rejects.toBeInstanceOf(ForbiddenError);
    }
    // … noch über die Betreiberfunktionen
    await expect(userService.setRoles(kaA, userA.id, { roles: [] })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(userService.create(kaA, staffInput() as never)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(userService.get(kaA, userA.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(userService.list(kaA, { limit: 10 })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('Betreiberkonten sind im Portal unerreichbar', async () => {
    const staff = await createUser({ type: 'staff' });
    await expect(
      userService.setCustomerUserStatus(kaA, staff.id, 'disabled'),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      userService.setCustomerUserRole(kaA, staff.id, { role: 'readonly' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(userService.remove(kaA, staff.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('Kunde-Benutzer (KB) darf nichts verwalten', async () => {
    await expect(
      userService.listCustomerUsers(kbA, f.customerA.id, { limit: 10 }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      userService.setCustomerUserStatus(kbA, userA.id, 'disabled'),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('Rolle ändern: ersetzt die Rolle beim Kunden, beendet Sessions, schreibt Audit', async () => {
    const target = await createUser({ type: 'customer', customerId: f.customerA.id });
    await assignRole(target.id, 'customer_user', { customerId: f.customerA.id });
    // Reseller-Rolle bei einem anderen Kunden bleibt unberührt
    await assignRole(target.id, 'readonly', { customerId: f.customerB.id });

    const dto = await userService.setCustomerUserRole(kaA, target.id, { role: 'customer_admin' });
    expect(dto.roles.map((r) => r.role)).toEqual(['customer_admin']); // Kunde A sieht nur Rollen bei sich
    const rows = await rolesOf(target.id);
    expect(rows.map((r) => `${r.role}@${r.customerId}`).sort()).toEqual(
      [`customer_admin@${f.customerA.id}`, `readonly@${f.customerB.id}`].sort(),
    );
    expect(revoke).toHaveBeenCalledWith(target.id);
    expect((await lastAudit('user', target.id, 'user.roles.update'))?.diff).toMatchObject({
      roles: [
        [`customer_user@customer:${f.customerA.id}`],
        [`customer_admin@customer:${f.customerA.id}`],
      ],
    });

    revoke.mockClear();
    await userService.setCustomerUserRole(kaA, target.id, { role: 'customer_admin' });
    expect(revoke).not.toHaveBeenCalled(); // keine Änderung ⇒ keine Sitzungen beenden
  });

  it('Deaktivieren/Aktivieren: Sessions enden, Status kehrt korrekt zurück', async () => {
    const target = await createUser({
      type: 'customer',
      customerId: f.customerA.id,
      passwordHash: 'x',
      status: 'active',
    });
    const disabled = await userService.setCustomerUserStatus(kaA, target.id, 'disabled');
    expect(disabled.status).toBe('disabled');
    expect(revoke).toHaveBeenCalledWith(target.id);
    expect((await lastAudit('user', target.id, 'user.disable'))?.diff).toEqual({
      status: ['active', 'disabled'],
    });
    expect((await userService.setCustomerUserStatus(kaA, target.id, 'active')).status).toBe(
      'active',
    );

    // Wer sich nie angemeldet hat, bleibt „eingeladen“
    const pending = await createUser({
      type: 'customer',
      customerId: f.customerA.id,
      status: 'disabled',
    });
    expect((await userService.setCustomerUserStatus(kaA, pending.id, 'active')).status).toBe(
      'invited',
    );
  });

  it('Reseller: Kunde-Admin zweier Kunden wählt den Kunden', async () => {
    const reseller = customerActor('customer_admin', [f.customerA.id, f.customerB.id]);
    await expect(
      userService.createCustomerUser(reseller, {
        email: email(),
        displayName: 'x',
        role: 'readonly',
        locale: 'de',
      }),
    ).resolves.toBeDefined(); // Standard: Heimat-Mandant
    const result = await userService.createCustomerUser(reseller, {
      customerId: f.customerB.id,
      email: email(),
      displayName: 'y',
      role: 'customer_user',
      locale: 'de',
    });
    const [row] = await getDb().select().from(users).where(eq(users.id, result.user.id));
    expect(row?.customerId).toBe(f.customerB.id);
  });

  it('Mandant aus dem Client wird nie übernommen: Betreiber braucht eine Kundenangabe', async () => {
    await expect(
      userService.createCustomerUser(sa, {
        email: email(),
        displayName: 'x',
        role: 'readonly',
        locale: 'de',
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });
});

describe('Rollen setzen (Betreiber)', () => {
  it('ersetzt manuelle Rollen, schreibt Audit mit Vorher/Nachher und beendet Sessions', async () => {
    const user = await createUser({ type: 'staff' });
    await assignRole(user.id, 'operator', { siteId: f.siteA.id });
    const dto = await userService.setRoles(sa, user.id, {
      roles: [
        { role: 'netadmin', scope: { type: 'site', siteId: f.siteB.id } },
        { role: 'readonly', scope: { type: 'global' } },
        { role: 'readonly', scope: { type: 'global' } }, // Dublette wird zusammengefasst
      ],
    });
    expect(dto.roles.map((r) => `${r.role}@${r.scopeLabel ?? 'global'}`).sort()).toEqual([
      'netadmin@BER1',
      'readonly@global',
    ]);
    expect((await lastAudit('user', user.id, 'user.roles.update'))?.diff).toEqual({
      roles: [[`operator@site:${f.siteA.id}`], [`netadmin@site:${f.siteB.id}`, 'readonly@global']],
    });
    expect(revoke).toHaveBeenCalledWith(user.id);
  });

  it('Kombinationsregel gilt auch hier – und ändert dann nichts', async () => {
    const user = await createUser({ type: 'staff' });
    await assignRole(user.id, 'readonly');
    await expect(
      userService.setRoles(sa, user.id, {
        roles: [{ role: 'superadmin', scope: { type: 'site', siteId: f.siteA.id } }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_role_scope' });
    expect((await rolesOf(user.id)).map((r) => r.role)).toEqual(['readonly']);
  });

  it('Entra-Rollen bleiben unberührt und sind nicht überschreibbar (managed_by_entra)', async () => {
    const user = await createUser({ type: 'staff' });
    await assignRole(user.id, 'netadmin', {}, 'entra_group');
    await assignRole(user.id, 'readonly', { siteId: f.siteA.id });

    // Ersetzen entfernt nur manuelle Rollen
    await userService.setRoles(sa, user.id, { roles: [] });
    const rows = await rolesOf(user.id);
    expect(rows.map((r) => `${r.role}/${r.source}`)).toEqual(['netadmin/entra_group']);

    // Dieselbe Rolle manuell zu vergeben, ist ein Konflikt mit der Entra-Verwaltung
    await expect(
      userService.setRoles(sa, user.id, {
        roles: [{ role: 'netadmin', scope: { type: 'global' } }],
      }),
    ).rejects.toMatchObject({ code: 'managed_by_entra' });
    expect((await userService.get(sa, user.id)).roles).toEqual([
      { role: 'netadmin', scope: { type: 'global' }, scopeLabel: null, source: 'entra_group' },
    ]);
  });

  it('Portal: von Entra verwaltete Kundenrolle ist nicht änderbar', async () => {
    const user = await createUser({ type: 'customer', customerId: f.customerA.id });
    await assignRole(user.id, 'customer_user', { customerId: f.customerA.id }, 'entra_app_role');
    await expect(
      userService.setCustomerUserRole(customerActor('customer_admin', f.customerA.id), user.id, {
        role: 'customer_admin',
      }),
    ).rejects.toMatchObject({ code: 'managed_by_entra' });
  });
});

describe('Letzter lokaler Superadmin', () => {
  beforeEach(async () => {
    // Nur die hier angelegten Superadmins zählen: Rollen anderer Tests entfernen.
    await getDb().delete(roleAssignments).where(eq(roleAssignments.role, 'superadmin'));
  });

  it('lässt sich weder deaktivieren, löschen noch entrechten', async () => {
    const only = await localSuperadmin();
    const attempts = [
      () => userService.update(sa, only.id, { status: 'disabled' }),
      () => userService.remove(sa, only.id),
      () => userService.setRoles(sa, only.id, { roles: [] }),
      () =>
        userService.setRoles(sa, only.id, {
          roles: [{ role: 'netadmin', scope: { type: 'global' } }],
        }),
    ];
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toMatchObject({ code: 'last_superadmin' });
    }
    expect((await rolesOf(only.id)).map((r) => r.role)).toEqual(['superadmin']);
    expect(revoke).not.toHaveBeenCalled();
    const [row] = await getDb().select().from(users).where(eq(users.id, only.id));
    expect(row).toMatchObject({ status: 'active', deletedAt: null });
  });

  it('mit einem zweiten lokalen Superadmin ist alles erlaubt – nur eben nicht beide', async () => {
    const a = await localSuperadmin();
    const b = await localSuperadmin();
    await expect(userService.update(sa, a.id, { status: 'disabled' })).resolves.toMatchObject({
      status: 'disabled',
    });
    await expect(userService.remove(sa, b.id)).rejects.toMatchObject({ code: 'last_superadmin' });
    // Wieder aktivieren, dann darf b gehen
    await userService.update(sa, a.id, { status: 'active' });
    await expect(userService.remove(sa, b.id)).resolves.toBeUndefined();
  });

  it('Entra-Superadmins, eingeladene und gesperrte Konten zählen nicht', async () => {
    const only = await localSuperadmin();
    const entra = await createUser({ type: 'staff', passwordHash: 'x', status: 'active' });
    await assignRole(entra.id, 'superadmin', {}, 'entra_group');
    const invited = await createUser({ type: 'staff', status: 'invited' }); // kein Passwort
    await assignRole(invited.id, 'superadmin');
    const disabled = await createUser({ type: 'staff', passwordHash: 'x', status: 'disabled' });
    await assignRole(disabled.id, 'superadmin');
    await expect(userService.update(sa, only.id, { status: 'disabled' })).rejects.toMatchObject({
      code: 'last_superadmin',
    });
  });

  it('andere Benutzer lassen sich frei ändern', async () => {
    await localSuperadmin();
    const other = await createUser({ type: 'staff', passwordHash: 'x', status: 'active' });
    await assignRole(other.id, 'netadmin');
    await expect(userService.update(sa, other.id, { status: 'disabled' })).resolves.toMatchObject({
      status: 'disabled',
    });
    await expect(userService.remove(sa, other.id)).resolves.toBeUndefined();
  });

  it('gleichzeitiges Entfernen beider Superadmins: genau einer gewinnt', async () => {
    const a = await localSuperadmin();
    const b = await localSuperadmin();
    const results = await Promise.allSettled([
      userService.remove(sa, a.id),
      userService.remove(sa, b.id),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: 'last_superadmin' });
    const alive = await getDb()
      .select()
      .from(users)
      .where(and(eq(users.type, 'staff')));
    expect(alive.filter((u) => [a.id, b.id].includes(u.id) && u.deletedAt === null)).toHaveLength(
      1,
    );
  });
});

describe('Ändern, Löschen, Einladung', () => {
  it('Update: Diff im Audit, Status-Wechsel beenden Sessions, Doppelter Benutzername', async () => {
    const user = await createUser({
      type: 'staff',
      passwordHash: 'x',
      status: 'active',
      username: 'alt.name',
    });
    const updated = await userService.update(sa, user.id, {
      displayName: 'Neuer Name',
      locale: 'en',
      username: 'neu.name',
    });
    expect(updated).toMatchObject({
      displayName: 'Neuer Name',
      locale: 'en',
      username: 'neu.name',
    });
    expect((await lastAudit('user', user.id, 'user.update'))?.diff).toMatchObject({
      displayName: [user.displayName, 'Neuer Name'],
      username: ['alt.name', 'neu.name'],
    });
    expect(revoke).not.toHaveBeenCalled();

    await userService.update(sa, user.id, { status: 'disabled' });
    expect(revoke).toHaveBeenCalledWith(user.id);
    await expect(lastAudit('user', user.id, 'user.disable')).resolves.toBeDefined();
    await userService.update(sa, user.id, { status: 'active' });
    expect((await userService.get(sa, user.id)).status).toBe('active');
    await expect(lastAudit('user', user.id, 'user.enable')).resolves.toBeDefined();

    const other = await createUser({ type: 'staff', username: 'schon.da' });
    await expect(
      userService.update(sa, user.id, { username: other.username }),
    ).rejects.toMatchObject({
      code: 'duplicate',
      details: { field: 'username' },
    });
  });

  it('Löschen: Soft-Delete, E-Mail wieder vergebbar, Sessions enden, Audit-Snapshot', async () => {
    const user = await createUser({ type: 'staff', email: email('del') });
    await userService.remove(sa, user.id);
    expect(revoke).toHaveBeenCalledWith(user.id);
    await expect(userService.get(sa, user.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await lastAudit('user', user.id, 'user.delete'))?.diff).toMatchObject({
      snapshot: { email: user.email },
    });
    await expect(
      userService.create(sa, staffInput({ email: user.email }) as never),
    ).resolves.toBeDefined();
  });

  it('Einladung erneut senden: nur für noch nicht aktivierte Konten', async () => {
    const pending = await createUser({ type: 'staff', status: 'invited' });
    const result = await userService.resendInvite(sa, pending.id);
    expect(result.inviteLink).toBe(`https://ipam.test/invite/token-${pending.id}`);
    const active = await createUser({ type: 'staff', status: 'active', passwordHash: 'x' });
    await expect(userService.resendInvite(sa, active.id)).rejects.toMatchObject({
      code: 'conflict',
    });
    const foreign = customerActor('customer_admin', f.customerB.id);
    const customerUser = await createUser({
      type: 'customer',
      customerId: f.customerA.id,
      status: 'invited',
    });
    await expect(userService.resendInvite(foreign, customerUser.id)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      userService.resendInvite(customerActor('customer_admin', f.customerA.id), customerUser.id),
    ).resolves.toBeDefined();
  });
});

describe('Liste und /me', () => {
  it('Superadmin sieht Betreiber und Kunden; Filter und Keyset-Paginierung', async () => {
    const c = await createCustomer();
    for (const n of ['a', 'b', 'c']) {
      await createUser({
        type: 'customer',
        customerId: c.id,
        email: `page-${n}-${++counter}@example.test`,
        displayName: `P ${n}`,
      });
    }
    const first = await userService.list(sa, { customerId: c.id, limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = await userService.list(sa, {
      customerId: c.id,
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    const all = await userService.list(sa, { type: 'staff', limit: 500 });
    expect(all.items.every((u) => u.type === 'staff')).toBe(true);
    expect((await userService.list(sa, { q: 'page-b', limit: 10 })).items).toHaveLength(1);
    for (const item of first.items) userStaffDtoSchema.parse(item);
  });

  it('gelöschte Benutzer erscheinen nicht', async () => {
    const user = await createUser({ type: 'staff', email: email('gone'), deletedAt: new Date() });
    expect(
      (await userService.list(sa, { q: 'gone', limit: 50 })).items.map((u) => u.id),
    ).not.toContain(user.id);
  });

  it('me(): Rollen mit Scope-Namen, Rechte, betreute Kunden', async () => {
    const reseller = customerActor('customer_admin', [f.customerA.id, f.customerB.id]);
    const me = await userService.me(reseller);
    expect(me.user).toMatchObject({ type: 'customer', customerId: f.customerA.id });
    expect(me.roles.map((r) => r.scopeLabel).sort()).toEqual(['Kunde A', 'Kunde B']);
    expect(me.customers).toEqual([
      { id: f.customerA.id, label: 'Kunde A' },
      { id: f.customerB.id, label: 'Kunde B' },
    ]);
    expect(me.permissions).toContain('customer_user.manage');
    expect(me.permissions).not.toContain('user.manage');

    const op = await userService.me(staffActor('operator', { siteId: f.siteB.id }));
    expect(op.roles).toEqual([
      {
        role: 'operator',
        scope: { type: 'site', siteId: f.siteB.id },
        scopeLabel: 'BER1',
        source: 'manual',
      },
    ]);
    expect(op.customers).toEqual([]);
  });

  it('me() nutzt die Daten des echten Kontos', async () => {
    const user = await createUser({
      type: 'staff',
      email: email('me'),
      displayName: 'Ich',
      locale: 'en',
    });
    const me = await userService.me({ ...staffActor('readonly'), userId: user.id });
    expect(me.user).toMatchObject({
      id: user.id,
      email: user.email,
      displayName: 'Ich',
      locale: 'en',
    });
  });
});
