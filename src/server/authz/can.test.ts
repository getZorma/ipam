/**
 * Grundtests der Rechteprüfung aus AP-00. Der vollständige Matrix-Testgenerator
 * (ein Integrationstest je Zelle gegen die Services) gehört zu AP-02.
 */
import { describe, expect, it } from 'vitest';
import { ROLES, type Role } from '@/server/contracts/enums';
import { ForbiddenError } from '@/server/errors';
import { asApiToken, customerActor, staffActor } from '@tests/factories/actors';
import { can, listPermissions, requirePermission } from './can';
import { PERMISSIONS, PERMISSION_MATRIX, ROLE_PERMISSIONS, matrixRow } from './permissions';
import { ROLE_DEFINITIONS, isValidRoleScope } from './roles';
import type { Actor } from './types';

const SITE = 1;
const OTHER_SITE = 2;
const CUSTOMER = 10;
const OTHER_CUSTOMER = 11;

const actorFor = (role: Role): Actor =>
  role === 'customer_admin' || role === 'customer_user'
    ? customerActor(role, CUSTOMER)
    : staffActor(role);

describe('Rechte-Matrix als Daten', () => {
  it('hat für jedes Recht genau eine Zeile und für jede Rolle eine Zelle', () => {
    expect(new Set(PERMISSION_MATRIX.map((r) => r.permission)).size).toBe(PERMISSION_MATRIX.length);
    for (const permission of PERMISSIONS) {
      const row = matrixRow(permission);
      expect(Object.keys(row.cells).sort()).toEqual([...ROLES].sort());
    }
  });

  it('deckt die Zeilen 1–27 aus Plan A §2.2 ab', () => {
    const numbers = new Set(PERMISSION_MATRIX.filter((r) => !r.supplement).map((r) => r.no));
    for (let n = 1; n <= 27; n++) expect(numbers.has(String(n)), `Zeile ${n}`).toBe(true);
  });

  it('Zeile 11: Gateway-Adressen über die Adresspflege – für niemanden, auch nicht Superadmin', () => {
    for (const role of ROLES) {
      expect(ROLE_PERMISSIONS[role].has('address.gateway_bypass')).toBe(false);
      expect(can(actorFor(role), 'address.gateway_bypass')).toBe(false);
    }
  });

  it('Nutzerentscheidung 4: Operator weist Kunden zu, legt aber keine Netze an', () => {
    const operator = staffActor('operator');
    expect(can(operator, 'assignment.prefix')).toBe(true);
    expect(can(operator, 'assignment.address')).toBe(true);
    expect(can(operator, 'customer.write')).toBe(true);
    expect(can(operator, 'prefix.allocate')).toBe(false);
    expect(can(operator, 'prefix.write')).toBe(false);
    expect(can(operator, 'network.edit')).toBe(false);
    expect(can(operator, 'network.gateways')).toBe(false);
    expect(can(operator, 'customer_user.manage')).toBe(false);
  });

  it('Gateways und Netzeinstellungen ändern nur Superadmin und Netzadmin', () => {
    for (const role of ROLES) {
      const expected = role === 'superadmin' || role === 'netadmin';
      expect(can(actorFor(role), 'network.edit'), role).toBe(expected);
      expect(can(actorFor(role), 'network.gateways'), role).toBe(expected);
    }
  });

  it('jede Zelle der Matrix stimmt mit can() überein (globaler bzw. eigener Kunden-Scope)', () => {
    for (const row of PERMISSION_MATRIX) {
      for (const role of ROLES) {
        const expected = row.cells[role] !== 'deny';
        expect(can(actorFor(role), row.permission), `#${row.no} ${row.permission} / ${role}`).toBe(
          expected,
        );
      }
    }
  });

  it('nur Superadmin verwaltet interne Benutzer, Einstellungen und Updates', () => {
    for (const permission of ['user.manage', 'system.settings', 'system.update'] as const) {
      for (const role of ROLES) {
        expect(can(actorFor(role), permission), `${permission}/${role}`).toBe(
          role === 'superadmin',
        );
      }
    }
  });
});

describe('Scopes', () => {
  it('Standort-Scope: schreiben nur am eigenen Standort, lesen zusätzlich Standortloses', () => {
    const netadmin = staffActor('netadmin', { siteId: SITE });
    expect(can(netadmin, 'prefix.write', { siteId: SITE })).toBe(true);
    expect(can(netadmin, 'prefix.write', { siteId: OTHER_SITE })).toBe(false);
    expect(can(netadmin, 'prefix.write', { siteId: null })).toBe(false);
    expect(can(netadmin, 'prefix.read', { siteId: null })).toBe(true);
    expect(can(netadmin, 'prefix.read', { siteId: OTHER_SITE })).toBe(false);
    expect(can(netadmin, 'network.gateways', { siteId: SITE })).toBe(true);
  });

  it('Zeile 2: Standorte ändert der Netzadmin nur mit globalem Scope', () => {
    expect(can(staffActor('netadmin'), 'site.write', { siteId: SITE })).toBe(true);
    expect(can(staffActor('netadmin', { siteId: SITE }), 'site.write', { siteId: SITE })).toBe(
      false,
    );
    expect(can(staffActor('netadmin', { siteId: SITE }), 'vlan.write', { siteId: SITE })).toBe(
      true,
    );
  });

  it('Kunden-Scope: nur Objekte des eigenen Mandanten', () => {
    const admin = customerActor('customer_admin', CUSTOMER);
    expect(can(admin, 'address.write', { siteId: SITE, customerId: CUSTOMER })).toBe(true);
    expect(can(admin, 'address.write', { siteId: SITE, customerId: OTHER_CUSTOMER })).toBe(false);
    expect(can(admin, 'address.write', { siteId: SITE, customerId: null })).toBe(false);
    expect(can(admin, 'customer_user.manage', { customerId: CUSTOMER })).toBe(true);
    expect(can(admin, 'customer_user.manage', { customerId: OTHER_CUSTOMER })).toBe(false);
    expect(can(customerActor('customer_user', CUSTOMER), 'customer_user.manage')).toBe(false);
  });

  it('Reseller: Rechte bei jedem betreuten Kunden', () => {
    const reseller = customerActor('customer_user', [CUSTOMER, OTHER_CUSTOMER]);
    expect(can(reseller, 'address.write', { customerId: OTHER_CUSTOMER })).toBe(true);
    expect(can(reseller, 'address.write', { customerId: 99 })).toBe(false);
  });

  it('readonly mit Kunden-Scope liest nur, was Kunde-Benutzer lesen dürfen', () => {
    const reader = customerActor('readonly', CUSTOMER);
    expect(can(reader, 'prefix.read', { customerId: CUSTOMER })).toBe(true);
    expect(can(reader, 'network.read', { customerId: CUSTOMER })).toBe(true);
    expect(can(reader, 'export.csv', { customerId: CUSTOMER })).toBe(true);
    expect(can(reader, 'prefix.read', { customerId: OTHER_CUSTOMER })).toBe(false);
    expect(can(reader, 'address.write', { customerId: CUSTOMER })).toBe(false);
    expect(can(reader, 'site.read')).toBe(false);
    expect(can(reader, 'audit.read')).toBe(false);
    expect(can(reader, 'prefix.next_free')).toBe(false);
  });

  it('readonly (Betreiber) liest alles, schreibt nichts', () => {
    const reader = staffActor('readonly');
    for (const row of PERMISSION_MATRIX) {
      if (row.access === 'write') expect(can(reader, row.permission), row.permission).toBe(false);
    }
    expect(can(reader, 'audit.read')).toBe(true);
    expect(can(reader, 'vpn.read')).toBe(true);
  });

  it('requirePermission wirft 403', () => {
    expect(() => requirePermission(staffActor('operator'), 'network.edit')).toThrow(ForbiddenError);
    expect(() => requirePermission(staffActor('netadmin'), 'network.edit')).not.toThrow();
  });
});

describe('API-Tokens', () => {
  it('wirken als Schnittmenge aus Token-Scopes und Benutzerrechten', () => {
    const token = asApiToken(staffActor('netadmin'), { scopes: ['prefix.read', 'user.manage'] });
    expect(can(token, 'prefix.read')).toBe(true);
    expect(can(token, 'prefix.write')).toBe(false);
    expect(can(token, 'user.manage')).toBe(false);
  });

  it('dürfen nie Benutzer verwalten, Einstellungen ändern oder Updates auslösen', () => {
    const token = asApiToken(staffActor('superadmin'));
    for (const permission of [
      'user.manage',
      'customer_user.manage',
      'system.settings',
      'system.update',
    ] as const) {
      expect(can(token, permission), permission).toBe(false);
    }
    expect(can(token, 'prefix.write')).toBe(true);
  });

  it('Read-only-Tokens schreiben nicht', () => {
    const token = asApiToken(staffActor('superadmin'), { readOnly: true });
    expect(can(token, 'prefix.read')).toBe(true);
    expect(can(token, 'export.csv')).toBe(true);
    expect(can(token, 'address.write')).toBe(false);
  });

  it('listPermissions entspricht can() ohne Objektbezug', () => {
    const operator = staffActor('operator');
    expect(listPermissions(operator)).toEqual(PERMISSIONS.filter((p) => can(operator, p)));
  });
});

describe('Rollen und Scope-Kombinationen (A §1.2)', () => {
  it('lässt nur die vorgesehenen Kombinationen zu', () => {
    expect(isValidRoleScope('staff', 'superadmin', 'global')).toBe(true);
    expect(isValidRoleScope('staff', 'superadmin', 'site')).toBe(false);
    expect(isValidRoleScope('staff', 'netadmin', 'site')).toBe(true);
    expect(isValidRoleScope('staff', 'operator', 'customer')).toBe(false);
    expect(isValidRoleScope('staff', 'readonly', 'customer')).toBe(false);
    expect(isValidRoleScope('customer', 'readonly', 'customer')).toBe(true);
    expect(isValidRoleScope('customer', 'readonly', 'global')).toBe(false);
    expect(isValidRoleScope('customer', 'customer_admin', 'customer')).toBe(true);
    expect(isValidRoleScope('staff', 'customer_admin', 'customer')).toBe(false);
    expect(isValidRoleScope('customer', 'netadmin', 'customer')).toBe(false);
  });

  it('definiert alle sechs Rollen', () => {
    expect(Object.keys(ROLE_DEFINITIONS).sort()).toEqual([...ROLES].sort());
  });
});
