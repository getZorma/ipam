import { describe, expect, it } from 'vitest';
import { claimList, computeEntraAccess, isValidJitDefaultRole, type MappingLike } from './grants';

const m = (overrides: Partial<MappingLike>): MappingLike => ({
  claimType: 'app_role',
  role: 'netadmin',
  scopeType: 'global',
  siteId: null,
  customerId: null,
  ...overrides,
});

describe('computeEntraAccess', () => {
  it('neues Konto: Betreiberrollen haben Vorrang, Kundenrollen werden dann verworfen', () => {
    const access = computeEntraAccess(
      [
        m({ role: 'netadmin' }),
        m({ claimType: 'group', role: 'customer_user', scopeType: 'customer', customerId: 3 }),
      ],
      null,
      null,
    );
    expect(access).toEqual({
      userType: 'staff',
      customerId: null,
      grants: [{ role: 'netadmin', scope: { type: 'global' }, source: 'entra_app_role' }],
    });
  });

  it('neues Konto nur mit Kundenrollen ⇒ Kundenkonto beim ersten Kunden', () => {
    const access = computeEntraAccess(
      [
        m({ role: 'customer_admin', scopeType: 'customer', customerId: 5 }),
        m({ claimType: 'group', role: 'readonly', scopeType: 'customer', customerId: 6 }),
      ],
      'readonly',
      null,
    );
    expect(access?.userType).toBe('customer');
    expect(access?.customerId).toBe(5);
    expect(access?.grants.map((g) => g.source)).toEqual(['entra_app_role', 'entra_group']);
  });

  it('Kundenkonto erbt nie Betreiberrollen', () => {
    const access = computeEntraAccess(
      [
        m({ role: 'superadmin' }),
        m({ role: 'customer_user', scopeType: 'customer', customerId: 1 }),
      ],
      'readonly',
      { type: 'customer', customerId: 1 },
    );
    expect(access?.grants).toEqual([
      {
        role: 'customer_user',
        scope: { type: 'customer', customerId: 1 },
        source: 'entra_app_role',
      },
    ]);
  });

  it('JIT-Standardrolle nur ohne Mapping und nur als globale Betreiberrolle', () => {
    expect(computeEntraAccess([], null, null)).toBeNull();
    expect(computeEntraAccess([], 'customer_user', null)).toBeNull();
    expect(computeEntraAccess([], 'operator', null)?.grants).toEqual([
      { role: 'operator', scope: { type: 'global' }, source: 'entra_app_role' },
    ]);
    expect(computeEntraAccess([], 'operator', { type: 'customer', customerId: 2 })?.grants).toEqual(
      [],
    );
    expect(isValidJitDefaultRole('superadmin')).toBe(true);
    expect(isValidJitDefaultRole('customer_admin')).toBe(false);
  });

  it('gelöschte Scope-Ziele werden ignoriert, Duplikate zusammengefasst', () => {
    const access = computeEntraAccess(
      [
        m({ role: 'operator', scopeType: 'site', siteId: 1 }),
        m({ claimType: 'group', role: 'operator', scopeType: 'site', siteId: 1 }),
        m({ role: 'operator', scopeType: 'site', siteId: 2, scopeDeleted: true }),
      ],
      null,
      { type: 'staff', customerId: null },
    );
    expect(access?.grants).toHaveLength(1);
  });

  it('claimList filtert Nicht-Strings', () => {
    expect(claimList(['a', 1, '', null, 'b'])).toEqual(['a', 'b']);
    expect(claimList('a')).toEqual([]);
  });
});
