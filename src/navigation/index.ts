import type { Permission } from '@/server/authz/permissions';
import type { NavGroup, NavItem } from './types';

export { STAFF_NAV } from './staff';
export { PORTAL_NAV } from './portal';
export type { NavGroup, NavItem, NavLabelKey, NavGroupKey } from './types';

/** Navigation auf die Einträge reduzieren, für die der Akteur mindestens ein Recht hat. */
export function filterNav(
  groups: readonly NavGroup[],
  permissions: readonly Permission[],
): NavGroup[] {
  const granted = new Set<Permission>(permissions);
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) => !item.permissions || item.permissions.some((p) => granted.has(p)),
      ),
    }))
    .filter((group) => group.items.length > 0);
}

/** Ist der Eintrag für den aktuellen Pfad aktiv? */
export function isNavItemActive(item: NavItem, pathname: string): boolean {
  if (item.match === 'exact') return pathname === item.href;
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}
