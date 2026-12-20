/**
 * Scope-Regeln aus Plan A §2.1 (AP-02): Standort-Scope, Kunden-Scope, Reseller, lesender
 * Kundenbenutzer, API-Tokens – und die Härtung gegen Grants, die nicht zum Benutzertyp passen.
 */
import { describe, expect, it } from 'vitest';
import { actorWithGrants, asApiToken, customerActor, staffActor } from '@tests/factories/actors';
import { scopeActors } from '@tests/matrix';
import type { RoleGrantRow } from '../repo/role-assignment-repo';
import { grantsFromRows, systemActor } from './actor';
import { can, listPermissions } from './can';
import { PERMISSIONS, PERMISSION_MATRIX, type Permission, matrixRow } from './permissions';
import type { Actor, Grant } from './types';

const SITE = 1;
const OTHER_SITE = 2;
const CUSTOMER = 10;
const OTHER_CUSTOMER = 11;

const actors = scopeActors({
  siteId: SITE,
  otherSiteId: OTHER_SITE,
  customerId: CUSTOMER,
  otherCustomerId: OTHER_CUSTOMER,
});

const writePermissions = PERMISSION_MATRIX.filter((row) => row.access === 'write').map(
  (row) => row.permission,
);
const readPermissions = PERMISSION_MATRIX.filter((row) => row.access === 'read').map(
  (row) => row.permission,
);

describe('Standort-Scope', () => {
  const globalNetadmin = actors.netadmin;
  const siteNetadmin = actors.siteNetadmin;

  it.each(PERMISSIONS.map((p) => [p] as const))(
    '%s: wie globaler Scope am eigenen Standort, nie an fremden Standorten',
    (permission) => {
      const row = matrixRow(permission);
      const globally = can(globalNetadmin, permission, { siteId: SITE });
      const expectedOwnSite = globally && !row.globalOnly?.includes('netadmin');
      expect(can(siteNetadmin, permission, { siteId: SITE })).toBe(expectedOwnSite);
      expect(can(siteNetadmin, permission, { siteId: OTHER_SITE })).toBe(false);
      expect(can(actors.otherSiteNetadmin, permission, { siteId: SITE })).toBe(false);
    },
  );

  it.each(writePermissions.map((p) => [p] as const))(
    '%s: standortlose Objekte sind mit Standort-Scope nicht änderbar',
    (permission) => {
      expect(can(siteNetadmin, permission, { siteId: null })).toBe(false);
      expect(can(siteNetadmin, permission, {})).toBe(false);
      expect(can(actors.siteOperator, permission, { siteId: null })).toBe(false);
    },
  );

  it.each(readPermissions.map((p) => [p] as const))(
    '%s: standortlose Objekte sind mit Standort-Scope lesbar (Kontext)',
    (permission) => {
      const globally = can(globalNetadmin, permission);
      expect(can(siteNetadmin, permission, { siteId: null })).toBe(globally);
    },
  );

  it('Zeile 2: Standorte ändert der Netzadmin nur mit globalem Scope – VLANs auch am Standort', () => {
    expect(can(globalNetadmin, 'site.write', { siteId: SITE })).toBe(true);
    expect(can(siteNetadmin, 'site.write', { siteId: SITE })).toBe(false);
    expect(can(siteNetadmin, 'site.write')).toBe(false);
    expect(listPermissions(siteNetadmin)).not.toContain('site.write');
    expect(can(siteNetadmin, 'vlan.write', { siteId: SITE })).toBe(true);
    expect(can(siteNetadmin, 'vlan.write', { siteId: OTHER_SITE })).toBe(false);
  });

  it('Entscheidung 5.1/2: Kunden (standortlos) sind mit Standort-Scope lesbar, nicht änderbar', () => {
    expect(can(actors.siteOperator, 'customer.read', { customerId: CUSTOMER })).toBe(true);
    expect(can(actors.siteOperator, 'customer.write', { customerId: CUSTOMER })).toBe(false);
    expect(can(actors.operator, 'customer.write', { customerId: CUSTOMER })).toBe(true);
  });

  it('mehrere Standorte: Rechte an jedem davon', () => {
    const actor = staffActor('operator', { siteIds: [SITE, OTHER_SITE] });
    expect(can(actor, 'address.write', { siteId: SITE })).toBe(true);
    expect(can(actor, 'address.write', { siteId: OTHER_SITE })).toBe(true);
    expect(can(actor, 'address.write', { siteId: 99 })).toBe(false);
  });

  it('gemischte Grants: die jeweils passende Rolle entscheidet je Standort', () => {
    const actor = actorWithGrants('staff', [
      { role: 'netadmin', scope: { type: 'site', siteId: SITE }, source: 'manual' },
      { role: 'readonly', scope: { type: 'global' }, source: 'manual' },
    ]);
    expect(can(actor, 'prefix.write', { siteId: SITE })).toBe(true);
    expect(can(actor, 'prefix.write', { siteId: OTHER_SITE })).toBe(false);
    expect(can(actor, 'prefix.read', { siteId: OTHER_SITE })).toBe(true);
    expect(can(actor, 'audit.read')).toBe(true);
  });
});

describe('Kunden-Scope', () => {
  it.each(PERMISSIONS.map((p) => [p] as const))(
    '%s: nie an Objekten fremder Kunden',
    (permission) => {
      for (const actor of [actors.customerAdmin, actors.customerUser, actors.customerReadonly]) {
        expect(can(actor, permission, { siteId: SITE, customerId: OTHER_CUSTOMER })).toBe(false);
        expect(can(actor, permission, { siteId: SITE, customerId: null })).toBe(false);
      }
    },
  );

  it('eigene Objekte nach Matrix: KA verwaltet Benutzer, KB nicht', () => {
    const own = { customerId: CUSTOMER };
    expect(can(actors.customerAdmin, 'customer_user.manage', own)).toBe(true);
    expect(can(actors.customerUser, 'customer_user.manage', own)).toBe(false);
    expect(can(actors.customerAdmin, 'import.addresses', own)).toBe(true);
    expect(can(actors.customerUser, 'import.addresses', own)).toBe(false);
    for (const actor of [actors.customerAdmin, actors.customerUser]) {
      expect(can(actor, 'address.write', own)).toBe(true);
      expect(can(actor, 'address.allocate', own)).toBe(true);
      expect(can(actor, 'network.read', own)).toBe(true);
      expect(can(actor, 'network.edit', own)).toBe(false);
      expect(can(actor, 'network.gateways', own)).toBe(false);
      expect(can(actor, 'prefix.write', own)).toBe(false);
      expect(can(actor, 'address.staff_fields', own)).toBe(false);
      expect(can(actor, 'site.read')).toBe(false);
    }
  });

  it('Reseller: Rechte bei jedem betreuten Kunden, sonst nirgends', () => {
    expect(can(actors.reseller, 'address.write', { customerId: CUSTOMER })).toBe(true);
    expect(can(actors.reseller, 'address.write', { customerId: OTHER_CUSTOMER })).toBe(true);
    expect(can(actors.reseller, 'address.write', { customerId: 99 })).toBe(false);
  });

  it('unterschiedliche Rollen je Kunde bleiben getrennt', () => {
    const actor = actorWithGrants('customer', [
      {
        role: 'customer_admin',
        scope: { type: 'customer', customerId: CUSTOMER },
        source: 'manual',
      },
      {
        role: 'readonly',
        scope: { type: 'customer', customerId: OTHER_CUSTOMER },
        source: 'manual',
      },
    ]);
    expect(can(actor, 'customer_user.manage', { customerId: CUSTOMER })).toBe(true);
    expect(can(actor, 'customer_user.manage', { customerId: OTHER_CUSTOMER })).toBe(false);
    expect(can(actor, 'address.write', { customerId: OTHER_CUSTOMER })).toBe(false);
    expect(can(actor, 'address.read', { customerId: OTHER_CUSTOMER })).toBe(true);
  });
});

describe('readonly mit Kunden-Scope (lesender Kundenbenutzer)', () => {
  const reader = actors.customerReadonly;

  it.each(PERMISSIONS.map((p) => [p] as const))('%s', (permission) => {
    const row = matrixRow(permission);
    // Genau der Leseanteil von Kunde-Benutzer.
    const expected = row.access === 'read' && row.cells.customer_user !== 'deny';
    expect(can(reader, permission)).toBe(expected);
    expect(can(reader, permission, { customerId: CUSTOMER })).toBe(expected);
    expect(can(reader, permission, { customerId: OTHER_CUSTOMER })).toBe(false);
  });

  it('schreibt nichts', () => {
    for (const permission of writePermissions) expect(can(reader, permission)).toBe(false);
  });
});

describe('API-Token', () => {
  it.each(PERMISSIONS.map((p) => [p] as const))(
    '%s: Schnittmenge, Read-only, tokenForbidden',
    (permission) => {
      const row = matrixRow(permission);
      const user = actors.superadmin;
      const userCan = can(user, permission);

      // Uneingeschränktes Token: alle Rechte des Benutzers außer den token-gesperrten.
      expect(can(actors.token, permission)).toBe(userCan && !row.tokenForbidden);
      // Read-only-Token: zusätzlich nur lesende Rechte.
      expect(can(actors.readOnlyToken, permission)).toBe(
        userCan && !row.tokenForbidden && row.access === 'read',
      );
      // Token-Scope ohne dieses Recht: nie.
      const others = PERMISSIONS.filter((p) => p !== permission);
      expect(can(asApiToken(user, { scopes: others }), permission)).toBe(false);
      // Token-Scope mit diesem Recht: nur, wenn der Benutzer es selbst hat (Schnittmenge).
      expect(can(asApiToken(user, { scopes: [permission] }), permission)).toBe(
        userCan && !row.tokenForbidden,
      );
      expect(can(asApiToken(staffActor('readonly'), { scopes: [permission] }), permission)).toBe(
        can(staffActor('readonly'), permission) && !row.tokenForbidden,
      );
    },
  );

  it('ein Token erweitert nie die Rechte des Benutzers', () => {
    const scopes: Permission[] = ['prefix.write', 'user.manage', 'prefix.read'];
    const token = actors.scopedToken(scopes);
    expect(can(token, 'prefix.write')).toBe(true);
    expect(can(token, 'prefix.read')).toBe(true);
    expect(can(token, 'user.manage')).toBe(false);
    expect(can(token, 'address.write')).toBe(false);
    const operatorToken = asApiToken(staffActor('operator'), { scopes });
    expect(can(operatorToken, 'prefix.write')).toBe(false);
  });

  it('Token-Scopes gelten zusätzlich zum Scope des Benutzers (Standort, Kunde)', () => {
    const siteToken = asApiToken(staffActor('netadmin', { siteId: SITE }));
    expect(can(siteToken, 'prefix.write', { siteId: SITE })).toBe(true);
    expect(can(siteToken, 'prefix.write', { siteId: OTHER_SITE })).toBe(false);
    const customerToken = asApiToken(customerActor('customer_admin', CUSTOMER));
    expect(can(customerToken, 'address.write', { customerId: CUSTOMER })).toBe(true);
    expect(can(customerToken, 'address.write', { customerId: OTHER_CUSTOMER })).toBe(false);
    // Benutzerverwaltung nie per Token – auch nicht für den Kunde-Admin.
    expect(can(customerToken, 'customer_user.manage', { customerId: CUSTOMER })).toBe(false);
  });
});

describe('Härtung (fail-closed)', () => {
  const grant = (role: Grant['role'], scope: Grant['scope']): Grant => ({
    role,
    scope,
    source: 'manual',
  });

  it('Betreiberrollen an einem Kundenkonto gewähren nichts', () => {
    const actor: Actor = {
      ...customerActor('customer_user', CUSTOMER),
      grants: [
        grant('superadmin', { type: 'global' }),
        grant('netadmin', { type: 'site', siteId: 1 }),
      ],
    };
    for (const permission of PERMISSIONS) {
      expect(can(actor, permission), permission).toBe(false);
      expect(can(actor, permission, { siteId: 1, customerId: CUSTOMER }), permission).toBe(false);
    }
  });

  it('Kundenrollen und Kunden-Scopes an einem Betreiber-Konto gewähren nichts', () => {
    const actor: Actor = {
      ...staffActor('readonly'),
      grants: [
        grant('customer_admin', { type: 'customer', customerId: CUSTOMER }),
        grant('readonly', { type: 'customer', customerId: CUSTOMER }),
        grant('customer_user', { type: 'global' }),
      ],
    };
    for (const permission of PERMISSIONS) {
      expect(can(actor, permission, { customerId: CUSTOMER }), permission).toBe(false);
    }
  });

  it('unzulässige Kombinationen (superadmin@site, customer_admin@global) gewähren nichts', () => {
    const staff: Actor = {
      ...staffActor('readonly'),
      grants: [grant('superadmin', { type: 'site', siteId: 1 })],
    };
    expect(can(staff, 'user.manage')).toBe(false);
    expect(can(staff, 'prefix.read', { siteId: 1 })).toBe(false);
    const customer: Actor = {
      ...customerActor('customer_user', CUSTOMER),
      grants: [grant('customer_admin', { type: 'global' })],
    };
    expect(can(customer, 'address.write', { customerId: CUSTOMER })).toBe(false);
  });

  it('unbekannte Rechte und Rollen: nein statt Ausnahme', () => {
    expect(can(staffActor('superadmin'), 'does.not.exist' as Permission)).toBe(false);
    const actor: Actor = {
      ...staffActor('readonly'),
      grants: [grant('root' as Grant['role'], { type: 'global' })],
    };
    expect(can(actor, 'prefix.read')).toBe(false);
  });

  it('ohne Grants: nichts', () => {
    const actor: Actor = { ...staffActor('superadmin'), grants: [] };
    expect(listPermissions(actor)).toEqual([]);
  });

  it('Systemakteur: alles außer Zeile 11', () => {
    const system = systemActor('Test');
    expect(can(system, 'prefix.write', { siteId: null })).toBe(true);
    expect(can(system, 'address.gateway_bypass')).toBe(false);
    expect(() => systemActor(' ')).toThrow();
  });
});

describe('grantsFromRows (role_assignments → Grants)', () => {
  const row = (
    partial: Partial<RoleGrantRow> & Pick<RoleGrantRow, 'role' | 'scopeType'>,
  ): RoleGrantRow => ({
    siteId: null,
    customerId: null,
    source: 'manual',
    siteDeleted: false,
    customerDeleted: false,
    ...partial,
  });

  it('übernimmt zum Benutzertyp passende Zuweisungen', () => {
    expect(
      grantsFromRows('staff', [
        row({ role: 'superadmin', scopeType: 'global' }),
        row({ role: 'netadmin', scopeType: 'site', siteId: 3, source: 'entra_app_role' }),
      ]),
    ).toEqual([
      { role: 'superadmin', scope: { type: 'global' }, source: 'manual' },
      { role: 'netadmin', scope: { type: 'site', siteId: 3 }, source: 'entra_app_role' },
    ]);
    expect(
      grantsFromRows('customer', [
        row({ role: 'customer_admin', scopeType: 'customer', customerId: 7 }),
      ]),
    ).toEqual([
      { role: 'customer_admin', scope: { type: 'customer', customerId: 7 }, source: 'manual' },
    ]);
  });

  it('verwirft Zuweisungen, die nicht zum Benutzertyp passen', () => {
    expect(
      grantsFromRows('customer', [
        row({ role: 'superadmin', scopeType: 'global' }),
        row({ role: 'readonly', scopeType: 'global' }),
        row({ role: 'netadmin', scopeType: 'site', siteId: 1 }),
      ]),
    ).toEqual([]);
    expect(
      grantsFromRows('staff', [
        row({ role: 'customer_admin', scopeType: 'customer', customerId: 7 }),
        row({ role: 'readonly', scopeType: 'customer', customerId: 7 }),
      ]),
    ).toEqual([]);
  });

  it('verwirft gelöschte Standorte/Kunden, widersprüchliche Spalten und Dubletten', () => {
    expect(
      grantsFromRows('staff', [
        row({ role: 'netadmin', scopeType: 'site', siteId: 1, siteDeleted: true }),
        row({ role: 'operator', scopeType: 'site', siteId: null }),
        row({ role: 'operator', scopeType: 'global', siteId: 4 }),
        row({ role: 'operator', scopeType: 'site', siteId: 2 }),
        row({ role: 'operator', scopeType: 'site', siteId: 2, source: 'entra_group' }),
      ]),
    ).toEqual([{ role: 'operator', scope: { type: 'site', siteId: 2 }, source: 'manual' }]);
    expect(
      grantsFromRows('customer', [
        row({ role: 'customer_user', scopeType: 'customer', customerId: 7, customerDeleted: true }),
        row({ role: 'customer_user', scopeType: 'customer', customerId: null }),
      ]),
    ).toEqual([]);
  });
});
