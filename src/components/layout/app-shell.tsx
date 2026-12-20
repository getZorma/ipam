import { cookies } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { type NavGroup, filterNav } from '@/navigation';
import type { Permission } from '@/server/authz/permissions';
import { AppSidebar } from './app-sidebar';
import { LanguageSwitcher } from './language-switcher';
import {
  CustomerSwitcherSlot,
  GlobalSearchSlot,
  MaintenanceBannerSlot,
  ReauthDialogSlot,
  UpdateBannerSlot,
  UserMenuSlot,
} from './slots';
import { ThemeToggle } from './theme-toggle';

/**
 * Seitenrahmen für Betreiber-Oberfläche und Kundenportal (AP-05): shadcn `Sidebar` aus den
 * Navigationsdaten (gefiltert mit `filterNav`), Kopfzeile mit den Slots, Hell-/Dunkelmodus und
 * Sprachumschalter. Die Slots stehen an festen Positionen; ihr Inhalt gehört den Fachpaketen.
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
  const t = await getTranslations('common.layout');
  const groups = filterNav(nav, permissions);
  const defaultOpen = (await cookies()).get('sidebar_state')?.value !== 'false';

  return (
    <SidebarProvider defaultOpen={defaultOpen} data-audience={audience}>
      <a
        href="#main-content"
        className="sr-only z-50 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('skipToContent')}
      </a>
      <AppSidebar audience={audience} groups={groups} />

      <div className="flex min-w-0 flex-1 flex-col">
        <MaintenanceBannerSlot />
        {audience === 'staff' ? <UpdateBannerSlot /> : null}
        <header className="sticky top-0 z-20 flex h-12 items-center gap-2 border-b bg-background/90 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/70">
          <SidebarTrigger aria-label={t('toggleSidebar')} />
          <span aria-hidden className="mx-1 h-4 w-px bg-border" />
          <div className="min-w-0 flex-1">
            {audience === 'staff' ? <GlobalSearchSlot /> : <CustomerSwitcherSlot />}
          </div>
          <ThemeToggle />
          <LanguageSwitcher />
          <span
            className="hidden max-w-48 truncate text-sm text-muted-foreground sm:inline"
            data-testid="user-label"
          >
            {userLabel}
          </span>
          <UserMenuSlot />
        </header>
        <main id="main-content" tabIndex={-1} className="flex-1 px-4 py-5 outline-none md:px-6">
          {children}
        </main>
      </div>
      <ReauthDialogSlot />
    </SidebarProvider>
  );
}
