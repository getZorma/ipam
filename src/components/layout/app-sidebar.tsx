import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarRail,
} from '@/components/ui/sidebar';
import type { NavGroup } from '@/navigation';
import { SidebarNavItem } from './sidebar-nav-item';

/**
 * Seitenleiste aus den Navigationsdaten (`src/navigation`, bereits mit `filterNav` gefiltert).
 * Einklappbar auf Symbole (Strg/Cmd+B), mobil als Schublade.
 */
export async function AppSidebar({
  audience,
  groups,
}: {
  audience: 'staff' | 'portal';
  groups: readonly NavGroup[];
}) {
  const t = await getTranslations();
  return (
    <Sidebar collapsible="icon" data-audience={audience}>
      <SidebarHeader className="h-12 justify-center border-b border-sidebar-border px-3 py-0">
        <Link
          href={audience === 'staff' ? '/' : '/portal'}
          className="flex items-center gap-2.5 rounded-md outline-hidden focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <span
            aria-hidden
            className="ip-text flex size-7 shrink-0 items-center justify-center rounded-md bg-sidebar-primary text-xs font-bold text-sidebar-primary-foreground"
          >
            ZI
          </span>
          <span className="flex min-w-0 flex-col leading-tight group-data-[collapsible=icon]:hidden">
            <span className="truncate text-sm font-semibold">{t('common.appName')}</span>
            <span className="truncate text-[0.7rem] tracking-wide text-sidebar-foreground/60 uppercase">
              {t(audience === 'staff' ? 'common.layout.operator' : 'common.layout.portal')}
            </span>
          </span>
        </Link>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label={t('common.layout.mainNavigation')} className="flex flex-col gap-1 py-1">
          {groups.map((group) => (
            <SidebarGroup key={group.id} className="py-1">
              <SidebarGroupLabel className="h-6 text-[0.68rem] font-medium tracking-wider text-sidebar-foreground/55 uppercase">
                {t(`nav.groups.${group.labelKey}`)}
              </SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {group.items.map((item) => (
                    <SidebarNavItem
                      key={item.id}
                      href={item.href}
                      match={item.match}
                      label={t(`nav.${item.labelKey}`)}
                      icon={<item.icon aria-hidden />}
                    />
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </nav>
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  );
}
