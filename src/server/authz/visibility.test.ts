/**
 * `Visibility` lässt sich außerhalb von `visibility.ts` nicht erzeugen (AP-02):
 * per Typ (Brand mit `unique symbol` – die `@ts-expect-error`-Zeilen brechen `pnpm typecheck`,
 * sobald der Typ offen wäre) und zur Laufzeit (Register der erzeugten Objekte).
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { actorWithGrants, customerActor, staffActor } from '@tests/factories/actors';
import {
  type Visibility,
  assertVisibility,
  isVisibility,
  seesCustomer,
  systemVisibility,
  visibilityFor,
} from './visibility';

describe('Typ: Visibility ist nur in visibility.ts erzeugbar', () => {
  it('Literale, Kopien und ungebrandete Objekte sind keine Visibility', () => {
    // @ts-expect-error – ein Literal trägt den Brand nicht
    const literal: Visibility = { kind: 'all' };
    // @ts-expect-error – auch nicht mit allen sichtbaren Feldern
    const customers: Visibility = { kind: 'customers', customerIds: [1] };
    // @ts-expect-error – der Brand ist ein nicht exportiertes `unique symbol`
    const fakeBrand: Visibility = { kind: 'all', [Symbol('visibilityBrand')]: true };

    expectTypeOf<{ kind: 'all' }>().not.toMatchTypeOf<Visibility>();
    expectTypeOf<{ kind: 'none' }>().not.toMatchTypeOf<Visibility>();
    expectTypeOf(visibilityFor).returns.toEqualTypeOf<Visibility>();
    expectTypeOf(systemVisibility).returns.toEqualTypeOf<Visibility>();

    // Zur Laufzeit werden die erschlichenen Objekte ebenfalls abgelehnt.
    for (const value of [literal, customers, fakeBrand]) {
      expect(isVisibility(value)).toBe(false);
      expect(() => assertVisibility(value)).toThrow(/Ungültiges Visibility-Objekt/);
    }
  });

  it('Repo-Funktionen verlangen den gebrandeten Typ', () => {
    const repoRead = (visibility: Visibility) => visibility.kind;
    // @ts-expect-error – ohne Brand kein Lesezugriff
    repoRead({ kind: 'all' });
    expect(repoRead(visibilityFor(staffActor('readonly')))).toBe('all');
  });
});

describe('Laufzeit: Register der erzeugten Objekte', () => {
  it('nur visibilityFor()/systemVisibility() liefern gültige Objekte', () => {
    const real = visibilityFor(staffActor('operator'));
    expect(isVisibility(real)).toBe(true);
    expect(() => assertVisibility(real)).not.toThrow();
    expect(isVisibility(systemVisibility('Test'))).toBe(true);

    // Kopie per Spread und Cast: abgelehnt.
    const copy = { ...real } as Visibility;
    expect(isVisibility(copy)).toBe(false);
    expect(isVisibility({ kind: 'all' } as unknown as Visibility)).toBe(false);
    for (const junk of [undefined, null, 'all', 1, {}]) expect(isVisibility(junk)).toBe(false);
  });

  it('erzeugte Objekte sind unveränderlich', () => {
    const visibility = visibilityFor(customerActor('customer_user', [5]));
    expect(Object.isFrozen(visibility)).toBe(true);
    expect(() => {
      (visibility as { kind: string }).kind = 'all';
    }).toThrow(TypeError);
    if (visibility.kind === 'customers') {
      expect(() => (visibility.customerIds as number[]).push(6)).toThrow(TypeError);
    }
  });
});

describe('visibilityFor', () => {
  it('Betreiber: global ⇒ alles, Standort-Scope ⇒ Standorte, ohne Grants ⇒ nichts', () => {
    expect(visibilityFor(staffActor('readonly')).kind).toBe('all');
    expect(visibilityFor(staffActor('operator', { siteIds: [2, 1, 2] }))).toMatchObject({
      kind: 'sites',
      siteIds: [2, 1],
    });
    expect(visibilityFor({ ...staffActor('superadmin'), grants: [] }).kind).toBe('none');
  });

  it('Kunden: nur die Kunden der eigenen Grants', () => {
    expect(visibilityFor(customerActor('customer_user', [5, 6, 5]))).toMatchObject({
      kind: 'customers',
      customerIds: [5, 6],
    });
  });

  it('ein Kundenkonto bekommt nie eine Betreibersicht – und umgekehrt', () => {
    const customer = actorWithGrants(
      'customer',
      [
        { role: 'superadmin', scope: { type: 'global' }, source: 'manual' },
        { role: 'netadmin', scope: { type: 'site', siteId: 1 }, source: 'manual' },
      ],
      { customerId: 5 },
    );
    expect(visibilityFor(customer).kind).toBe('none');

    const staff = actorWithGrants('staff', [
      { role: 'customer_admin', scope: { type: 'customer', customerId: 5 }, source: 'manual' },
      { role: 'readonly', scope: { type: 'customer', customerId: 5 }, source: 'manual' },
    ]);
    expect(visibilityFor(staff).kind).toBe('none');
  });

  it('API-Tokens sehen dasselbe wie ihr Benutzer (Rechte schränkt can() ein)', () => {
    const actor = { ...staffActor('operator', { siteId: 3 }), authMethod: 'api_token' as const };
    expect(visibilityFor(actor)).toMatchObject({ kind: 'sites', siteIds: [3] });
  });

  it('seesCustomer', () => {
    expect(seesCustomer(visibilityFor(staffActor('readonly')), 9)).toBe(true);
    expect(seesCustomer(visibilityFor(staffActor('operator', { siteId: 1 })), 9)).toBe(true);
    expect(seesCustomer(visibilityFor(customerActor('customer_user', 5)), 5)).toBe(true);
    expect(seesCustomer(visibilityFor(customerActor('customer_user', 5)), 9)).toBe(false);
    expect(seesCustomer(visibilityFor({ ...staffActor('readonly'), grants: [] }), 5)).toBe(false);
  });

  it('systemVisibility verlangt eine Begründung', () => {
    expect(() => systemVisibility('')).toThrow();
    expect(systemVisibility('Login')).toMatchObject({ kind: 'all', systemReason: 'Login' });
  });
});
