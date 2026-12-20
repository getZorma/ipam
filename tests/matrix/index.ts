/**
 * Matrix-Testgenerator (AP-02, Plan A §2.4): Die Rechte-Matrix aus A §2.2 liegt als Daten vor
 * (`PERMISSION_MATRIX`) und erzeugt je Zelle einen Test.
 *
 * Für Service-Pakete:
 *
 *   describeMatrix(
 *     'vlan.write',
 *     async (actor, expectAllowed) => {
 *       await expectCell(() => vlanService.update(actor, vlan.id, input), expectAllowed);
 *     },
 *     { fixture: () => ({ customerId: fixture.customerA.id }) },
 *   );
 *
 * erzeugt sechs Tests (je Rolle einen): Betreiberrollen mit globalem Scope, Kundenrollen beim
 * Kunden der Fixture. `expectCell()` prüft: erlaubt ⇒ der Aufruf gelingt; nicht erlaubt ⇒
 * `ForbiddenError` (403) bzw. – wenn das Objekt für die Rolle gar nicht sichtbar ist –
 * `NotFoundError` (404).
 *
 * Für Scope-Tests liefert {@link scopeActors} die üblichen Sonderfälle (Standort-Scope, fremder
 * Standort, Reseller, lesender Kundenbenutzer, API-Tokens).
 */
import { describe, expect, it } from 'vitest';
import {
  type MatrixCell,
  type MatrixRow,
  PERMISSION_MATRIX,
  type Permission,
  matrixRow,
} from '@/server/authz/permissions';
import { ROLE_DEFINITIONS } from '@/server/authz/roles';
import type { Actor } from '@/server/authz/types';
import { ROLES, type Role } from '@/server/contracts/enums';
import { AppError, ForbiddenError, NotFoundError, UnauthenticatedError } from '@/server/errors';
import { asApiToken, customerActor, staffActor } from '@tests/factories/actors';

export const MATRIX_ROLES: readonly Role[] = ROLES;

/** Kunde (und optional Standort) der Fixture, auf die sich die Akteure beziehen. */
export interface MatrixFixture {
  /** Kunde der Kundenrollen (KA, KB). */
  customerId: number;
}

/** Fester Pseudo-Kunde für Tests ohne Datenbank (reine `can()`-Prüfungen). */
export const DEFAULT_MATRIX_FIXTURE: MatrixFixture = { customerId: 10 };

export interface MatrixCellInfo {
  permission: Permission;
  row: MatrixRow;
  role: Role;
  /** Kürzel aus A §2.2 (SA, NA, OP, RO, KA, KB). */
  short: string;
  cell: MatrixCell;
  /** `false` nur bei ❌. */
  allowed: boolean;
}

/** Erwartung einer Zelle: alles außer ❌ ist erlaubt (👁 und „eig.“ im jeweiligen Scope). */
export const isAllowedCell = (cell: MatrixCell): boolean => cell !== 'deny';

/** Alle Zellen einer Matrixzeile. */
export function matrixCells(permission: Permission): MatrixCellInfo[] {
  const row = matrixRow(permission);
  return MATRIX_ROLES.map((role) => ({
    permission,
    row,
    role,
    short: ROLE_DEFINITIONS[role].short,
    cell: row.cells[role],
    allowed: isAllowedCell(row.cells[role]),
  }));
}

/** Alle Zellen der gesamten Matrix (Zeilen × Rollen). */
export function allMatrixCells(): MatrixCellInfo[] {
  return PERMISSION_MATRIX.flatMap((row) => matrixCells(row.permission));
}

/**
 * Akteur einer Matrix-Rolle: Betreiberrollen mit globalem Scope, Kundenrollen (KA, KB) beim
 * Kunden der Fixture. `readonly` ist hier der Betreiber-Leser (Spalte RO); den lesenden
 * Kundenbenutzer liefert {@link scopeActors}.
 */
export function matrixActor(role: Role, fixture: MatrixFixture = DEFAULT_MATRIX_FIXTURE): Actor {
  switch (role) {
    case 'customer_admin':
    case 'customer_user':
      return customerActor(role, fixture.customerId);
    default:
      return staffActor(role);
  }
}

export function matrixActors(fixture: MatrixFixture = DEFAULT_MATRIX_FIXTURE): Record<Role, Actor> {
  return Object.fromEntries(
    MATRIX_ROLES.map((role) => [role, matrixActor(role, fixture)]),
  ) as Record<Role, Actor>;
}

export interface MatrixTestContext extends MatrixCellInfo {
  fixture: MatrixFixture;
}

export interface DescribeMatrixOptions {
  /**
   * Liefert Kunde der Fixture – wird erst im Test ausgewertet (die Fixture entsteht in
   * `beforeAll`). Ohne Angabe: {@link DEFAULT_MATRIX_FIXTURE}.
   */
  fixture?: () => MatrixFixture | Promise<MatrixFixture>;
  /** Nur diese Rollen prüfen (Standard: alle sechs). */
  roles?: readonly Role[];
  /** Zusatz zum Titel, wenn dasselbe Recht mehrfach geprüft wird (z. B. je Service-Funktion). */
  title?: string;
  /** Eigener Akteur je Rolle (z. B. mit echter Benutzer-ID aus der Datenbank). */
  actorFor?: (role: Role, fixture: MatrixFixture) => Actor | Promise<Actor>;
}

/**
 * Erzeugt je Rolle einen Test für die Matrixzeile des Rechts.
 *
 * @param run Prüfung der Zelle: `expectAllowed` ist die Erwartung aus `PERMISSION_MATRIX`.
 */
export function describeMatrix(
  permission: Permission,
  run: (actor: Actor, expectAllowed: boolean, context: MatrixTestContext) => void | Promise<void>,
  options: DescribeMatrixOptions = {},
): void {
  const row = matrixRow(permission);
  const cells = matrixCells(permission).filter(
    (cell) => !options.roles || options.roles.includes(cell.role),
  );
  const suffix = options.title ? ` – ${options.title}` : '';

  describe(`Matrix #${row.no} ${permission}: ${row.label}${suffix}`, () => {
    it.each(
      cells.map((cell) => [cell.short, cell.allowed ? 'erlaubt' : 'verboten', cell] as const),
    )('%s: %s', async (_short, _expectation, cell) => {
      const fixture = (await options.fixture?.()) ?? DEFAULT_MATRIX_FIXTURE;
      const actor = options.actorFor
        ? await options.actorFor(cell.role, fixture)
        : matrixActor(cell.role, fixture);
      await run(actor, cell.allowed, { ...cell, fixture });
    });
  });
}

/** Erzeugt für JEDE Zeile der Matrix die Tests je Rolle (ein Test je Zelle). */
export function describeFullMatrix(
  run: (actor: Actor, expectAllowed: boolean, context: MatrixTestContext) => void | Promise<void>,
  options: DescribeMatrixOptions = {},
): void {
  for (const row of PERMISSION_MATRIX) describeMatrix(row.permission, run, options);
}

export interface ExpectCellOptions {
  /**
   * Wie äußert sich „nicht erlaubt“?
   * - `forbidden` (Standard): `ForbiddenError` – das Objekt ist sichtbar, die Aktion verboten.
   * - `not_found`: `NotFoundError` – das Objekt ist für die Rolle nicht sichtbar.
   * - `any`: eines von beiden.
   */
  denied?: 'forbidden' | 'not_found' | 'any';
  /**
   * Fehler, die bei „erlaubt“ hingenommen werden (z. B. ein fachlicher Konflikt, der erst nach
   * der Rechteprüfung entsteht). Nie hingenommen: 401, 403, 404.
   */
  tolerate?: (error: AppError) => boolean;
}

/**
 * Prüft das Ergebnis eines Service-Aufrufs gegen die Erwartung der Matrixzelle.
 *
 * @returns Rückgabewert des Aufrufs, wenn er gelang – sonst `undefined`.
 */
export async function expectCell<T>(
  call: () => T | Promise<T>,
  expectAllowed: boolean,
  options: ExpectCellOptions = {},
): Promise<T | undefined> {
  let result: T | undefined;
  let thrown: unknown;
  try {
    result = await call();
  } catch (error) {
    thrown = error;
  }

  const isDenial =
    thrown instanceof ForbiddenError ||
    thrown instanceof NotFoundError ||
    thrown instanceof UnauthenticatedError;

  if (expectAllowed) {
    if (thrown === undefined) return result;
    if (!isDenial && thrown instanceof AppError && options.tolerate?.(thrown)) return undefined;
    expect.fail(
      `erwartet: erlaubt – erhalten: ${thrown instanceof AppError ? `${thrown.status} ${thrown.code}` : String(thrown)}`,
    );
  }

  if (thrown === undefined) {
    expect.fail('erwartet: nicht erlaubt – der Aufruf ist gelungen');
  }
  const denied = options.denied ?? 'forbidden';
  if (denied === 'forbidden') expect(thrown).toBeInstanceOf(ForbiddenError);
  else if (denied === 'not_found') expect(thrown).toBeInstanceOf(NotFoundError);
  else expect(thrown instanceof ForbiddenError || thrown instanceof NotFoundError).toBe(true);
  return undefined;
}

/** Bezugsobjekte für Scope-Tests. */
export interface ScopeFixture {
  siteId: number;
  otherSiteId: number;
  customerId: number;
  otherCustomerId: number;
}

/**
 * Akteure für die Scope-Regeln aus A §2.1:
 * - Standort-Scope: schreiben nur am eigenen Standort, lesen zusätzlich Standortloses;
 * - Kunden-Scope, Reseller (mehrere Kunden), lesender Kundenbenutzer (`readonly` beim Kunden);
 * - API-Tokens: Schnittmenge aus Token-Scopes und Benutzerrechten, Read-only, nie
 *   `tokenForbidden`-Rechte.
 */
export function scopeActors(fixture: ScopeFixture) {
  const superadmin = staffActor('superadmin');
  const netadmin = staffActor('netadmin');
  return {
    superadmin,
    netadmin,
    operator: staffActor('operator'),
    staffReadonly: staffActor('readonly'),
    /** Netzadmin nur für `siteId`. */
    siteNetadmin: staffActor('netadmin', { siteId: fixture.siteId }),
    /** Operator nur für `siteId`. */
    siteOperator: staffActor('operator', { siteId: fixture.siteId }),
    /** Leser nur für `siteId`. */
    siteReadonly: staffActor('readonly', { siteId: fixture.siteId }),
    /** Netzadmin eines anderen Standorts. */
    otherSiteNetadmin: staffActor('netadmin', { siteId: fixture.otherSiteId }),
    customerAdmin: customerActor('customer_admin', fixture.customerId),
    customerUser: customerActor('customer_user', fixture.customerId),
    /** RO mit Kunden-Scope: der lesende Kundenbenutzer. */
    customerReadonly: customerActor('readonly', fixture.customerId),
    /** Benutzer eines anderen Kunden (Mandantentest: fremde Objekte ⇒ 404). */
    otherCustomerAdmin: customerActor('customer_admin', fixture.otherCustomerId),
    otherCustomerUser: customerActor('customer_user', fixture.otherCustomerId),
    /** Kundenbenutzer mit Rollen bei beiden Kunden. */
    reseller: customerActor('customer_user', [fixture.customerId, fixture.otherCustomerId]),
    /** API-Token eines Superadmins ohne Einschränkung (außer `tokenForbidden`). */
    token: asApiToken(superadmin),
    /** Read-only-Token eines Superadmins. */
    readOnlyToken: asApiToken(superadmin, { readOnly: true }),
    /** Token eines Netzadmins, beschränkt auf einzelne Rechte. */
    scopedToken: (scopes: readonly Permission[]) => asApiToken(netadmin, { scopes }),
  };
}

export type ScopeActors = ReturnType<typeof scopeActors>;
