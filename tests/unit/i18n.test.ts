import { describe, expect, it } from 'vitest';
import { MESSAGE_NAMESPACES } from '@/i18n/config';
import de from '@/i18n/messages/de';
import en from '@/i18n/messages/en';
import { PORTAL_NAV, STAFF_NAV, filterNav } from '@/navigation';
import { listPermissions } from '@/server/authz/can';
import { ERROR_CODES } from '@/server/contracts/problem';
import { customerActor, staffActor } from '@tests/factories/actors';

function keys(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object') return [prefix];
  return Object.entries(value).flatMap(([key, child]) =>
    keys(child, prefix ? `${prefix}.${key}` : key),
  );
}

describe('Übersetzungen', () => {
  it('haben je Sprache dieselben Namespaces wie die Konfiguration', () => {
    expect(Object.keys(de)).toEqual([...MESSAGE_NAMESPACES]);
    expect(Object.keys(en)).toEqual([...MESSAGE_NAMESPACES]);
  });

  it('Englisch hat dieselben Schlüssel wie Deutsch', () => {
    expect(keys(en).sort()).toEqual(keys(de).sort());
  });

  it('jeder Fehlercode ist übersetzt', () => {
    expect(Object.keys(de.errors).sort()).toEqual([...ERROR_CODES].sort());
  });
});

describe('Navigation als Daten', () => {
  const items = [...STAFF_NAV, ...PORTAL_NAV].flatMap((group) => group.items);

  it('jeder Eintrag hat ein Label in beiden Sprachen', () => {
    for (const item of items) {
      expect(de.nav[item.labelKey], item.id).toBeTypeOf('string');
      expect(en.nav[item.labelKey], item.id).toBeTypeOf('string');
    }
  });

  it('das Portal enthält keine Verwaltungsseiten', () => {
    for (const item of PORTAL_NAV.flatMap((group) => group.items)) {
      expect(item.href.startsWith('/portal') || item.href.startsWith('/account'), item.href).toBe(
        true,
      );
    }
  });

  it('wird nach Rechten gefiltert', () => {
    const ids = (actor: Parameters<typeof listPermissions>[0], nav = STAFF_NAV) =>
      filterNav(nav, listPermissions(actor)).flatMap((g) => g.items.map((i) => i.id));

    expect(ids(staffActor('superadmin'))).toContain('adminUpdates');
    expect(ids(staffActor('operator'))).not.toContain('adminUpdates');
    expect(ids(staffActor('operator'))).not.toContain('adminUsers');
    expect(ids(staffActor('operator'))).not.toContain('trash');
    expect(ids(staffActor('readonly'))).toContain('audit');
    expect(ids(customerActor('customer_admin', 1), PORTAL_NAV)).toContain('portalUsers');
    expect(ids(customerActor('customer_user', 1), PORTAL_NAV)).not.toContain('portalUsers');
  });
});
