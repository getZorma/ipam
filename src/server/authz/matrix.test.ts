/**
 * Rechte-Matrix aus Plan A §2.2 gegen `can()` – ein Test je Zelle (AP-02).
 *
 * Erzeugt mit dem Matrix-Testgenerator aus `tests/matrix`, den auch die Service-Pakete für
 * ihre Funktionen verwenden. Hier wird die Rechteprüfung selbst abgesichert: ohne Objektbezug
 * (Grobprüfung der Wrapper), am eigenen Objekt und am fremden Objekt.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MATRIX_FIXTURE,
  MATRIX_ROLES,
  allMatrixCells,
  describeFullMatrix,
  describeMatrix,
  expectCell,
  matrixActor,
  matrixCells,
} from '@tests/matrix';
import { ForbiddenError, NotFoundError, ValidationError } from '../errors';
import { can, canAny, listPermissions, requirePermission } from './can';
import { PERMISSIONS, PERMISSION_MATRIX, ROLE_PERMISSIONS } from './permissions';

const SITE = 1;
const OWN_CUSTOMER = DEFAULT_MATRIX_FIXTURE.customerId;
const OTHER_CUSTOMER = OWN_CUSTOMER + 1;

describe('Vollständigkeit', () => {
  it('jedes Recht hat eine Matrixzeile mit sechs Zellen', () => {
    expect(PERMISSION_MATRIX.map((row) => row.permission).sort()).toEqual([...PERMISSIONS].sort());
    expect(allMatrixCells()).toHaveLength(PERMISSIONS.length * MATRIX_ROLES.length);
  });

  it('ROLE_PERMISSIONS entspricht genau den Zellen ohne ❌', () => {
    for (const cell of allMatrixCells()) {
      expect(
        ROLE_PERMISSIONS[cell.role].has(cell.permission),
        `${cell.permission}/${cell.short}`,
      ).toBe(cell.allowed);
    }
  });
});

// --- Ein Test je Zelle: Grobprüfung (ohne Objektbezug) und Prüfung am eigenen Objekt -------
describeFullMatrix((actor, expectAllowed, { permission, cell }) => {
  // 1. Grobprüfung, wie sie withApi/authedAction durchführen.
  expect(can(actor, permission)).toBe(expectAllowed);
  expect(listPermissions(actor).includes(permission)).toBe(expectAllowed);

  // 2. Am eigenen Objekt: Standort beliebig (globaler Scope), Kunde = Kunde der Fixture.
  const own = { siteId: SITE, customerId: OWN_CUSTOMER };
  expect(can(actor, permission, own)).toBe(expectAllowed);

  // 3. Am Objekt eines fremden Mandanten: Betreiber unverändert, Kundenrollen nie.
  const foreign = { siteId: SITE, customerId: OTHER_CUSTOMER };
  const expectForeign = expectAllowed && actor.type === 'staff';
  expect(can(actor, permission, foreign)).toBe(expectForeign);
  if (cell === 'own') expect(can(actor, permission, foreign)).toBe(false);

  // 4. requirePermission wirft genau dann 403.
  if (expectAllowed) expect(() => requirePermission(actor, permission, own)).not.toThrow();
  else expect(() => requirePermission(actor, permission, own)).toThrow(ForbiddenError);
});

describe('Kundenrollen: Objekte ohne Kundenbezug sind nie „eigene“', () => {
  for (const cell of allMatrixCells().filter(
    (c) => c.role === 'customer_admin' || c.role === 'customer_user',
  )) {
    it(`#${cell.row.no} ${cell.permission} / ${cell.short}`, () => {
      const actor = matrixActor(cell.role);
      expect(can(actor, cell.permission, { siteId: SITE, customerId: null })).toBe(false);
      expect(can(actor, cell.permission, { siteId: SITE })).toBe(false);
    });
  }
});

describe('Generator und Hilfen', () => {
  it('matrixCells liefert je Rolle die Erwartung der Zeile', () => {
    expect(matrixCells('network.gateways').map((c) => [c.short, c.allowed])).toEqual([
      ['SA', true],
      ['NA', true],
      ['OP', false],
      ['RO', false],
      ['KA', false],
      ['KB', false],
    ]);
    expect(matrixCells('address.gateway_bypass').every((c) => !c.allowed)).toBe(true);
  });

  it('canAny: eines der Rechte genügt', () => {
    const operator = matrixActor('operator');
    expect(canAny(operator, ['audit.read', 'history.read'])).toBe(true);
    expect(canAny(operator, ['audit.read', 'user.manage'])).toBe(false);
    expect(canAny(operator, [])).toBe(false);
  });

  it('expectCell: erlaubt ⇒ Aufruf gelingt, sonst 403 bzw. 404', async () => {
    await expect(expectCell(() => 42, true)).resolves.toBe(42);
    await expectCell(() => {
      throw new ForbiddenError();
    }, false);
    await expectCell(
      () => {
        throw new NotFoundError('prefix');
      },
      false,
      { denied: 'not_found' },
    );
    await expectCell(
      () => {
        throw new NotFoundError('prefix');
      },
      false,
      { denied: 'any' },
    );

    // Verletzte Erwartungen schlagen fehl.
    await expect(expectCell(() => 1, false)).rejects.toThrow(/nicht erlaubt/);
    await expect(
      expectCell(() => {
        throw new ForbiddenError();
      }, true),
    ).rejects.toThrow(/403 forbidden/);
    await expect(
      expectCell(() => {
        throw new NotFoundError('prefix');
      }, false),
    ).rejects.toThrow();
    // Bei „erlaubt“ werden nur ausdrücklich hingenommene Fachfehler akzeptiert – nie 403/404.
    await expect(
      expectCell(
        () => {
          throw new ValidationError([]);
        },
        true,
        { tolerate: (error) => error.code === 'validation_failed' },
      ),
    ).resolves.toBeUndefined();
    await expect(
      expectCell(
        () => {
          throw new NotFoundError();
        },
        true,
        { tolerate: () => true },
      ),
    ).rejects.toThrow(/404 not_found/);
  });
});

// Beispiel für die Verwendung in Service-Paketen (hier gegen eine Attrappe eines Service).
describeMatrix(
  'vlan.write',
  async (actor, expectAllowed) => {
    const fakeService = async () => {
      requirePermission(actor, 'vlan.write', { siteId: SITE });
      return 'ok';
    };
    await expectCell(fakeService, expectAllowed);
  },
  { title: 'Beispiel describeMatrix + expectCell' },
);
