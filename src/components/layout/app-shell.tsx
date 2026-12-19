import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { type NavGroup, filterNav } from '@/navigation';
import type { Permission } from '@/server/authz/permissions';
import {
  CustomerSwitcherSlot,
  GlobalSearchSlot,
  MaintenanceBannerSlot,
  ReauthDialogSlot,
  UpdateBannerSlot,
  UserMenuSlot,
} from './slots';

/**
 * Seitenrahmen für Betreiber-Oberfläche und Kundenportal – Grundfassung aus AP-00.
 * Besitzer ist AP-05 (Seitenleiste mit shadcn `Sidebar`, aktive Einträge, mobile Ansicht,
 * Hell-/Dunkelmodus). Die Slots bleiben an ihren Positionen.
 */
export async function AppShell({
  audience,
  nav,
  permissions,
  userLabel,
  children,
}: {
  audience: 'staff' | 'portal';
  nav: readonly NavGroup[];
  permissions: readonly Permission[];
  userLabel: string;
  children: ReactNode;
}) {
  const t = await getTranslations();
  const groups = filterNav(nav, permissions);

  return (
    <div className="flex min-h-svh" data-audience={audience}>
      <aside className="hidden w-64 shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground md:flex">
        <div className="flex h-14 items-center gap-2 border-b px-4 font-semibold">
          <Link href={audience === 'staff' ? '/' : '/portal'}>{t('common.appName')}</Link>
        </div>
        <nav
          className="flex flex-1 flex-col gap-4 overflow-y-auto p-3"
          aria-label="Hauptnavigation"
        >
          {groups.map((group) => (
            <div key={group.id} className="flex flex-col gap-1">
              <p className="px-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {t(`nav.groups.${group.labelKey}`)}
              </p>
              {group.items.map((item) => (
                <Link
                  key={item.id}
                  href={item.href}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                >
                  <item.icon className="size-4 shrink-0" aria-hidden />
                  {t(`nav.${item.labelKey}`)}
                </Link>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <MaintenanceBannerSlot />
        {audience === 'staff' ? <UpdateBannerSlot /> : null}
        <header className="flex h-14 items-center gap-3 border-b px-4">
          <div className="flex-1">
            {audience === 'staff' ? <GlobalSearchSlot /> : <CustomerSwitcherSlot />}
          </div>
          <span className="text-sm text-muted-foreground" data-testid="user-label">
            {userLabel}
          </span>
          <UserMenuSlot />
        </header>
        <main className="flex-1 p-6">{children}</main>
      </div>
      <ReauthDialogSlot />
    </div>
  );
}
