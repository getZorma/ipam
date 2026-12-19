'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/components/ui/sidebar';
import { type NavItem, isNavItemActive } from '@/navigation';

/**
 * Ein Eintrag der Seitenleiste. Die Seitenleiste rendert die Navigation serverseitig aus
 * `src/navigation` (Symbole sind Komponenten und nicht serialisierbar) – nur der aktive
 * Zustand hängt vom Pfad ab und braucht den Browser.
 */
export function SidebarNavItem({
  href,
  match,
  label,
  icon,
}: {
  href: string;
  match?: NavItem['match'];
  label: string;
  icon: ReactNode;
}) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  // `isNavItemActive` liest nur `href` und `match`.
  const active = isNavItemActive({ href, match } as NavItem, pathname);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={label}>
        <Link
          href={href}
          aria-current={active ? 'page' : undefined}
          onClick={() => setOpenMobile(false)}
        >
          {icon}
          <span>{label}</span>
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
