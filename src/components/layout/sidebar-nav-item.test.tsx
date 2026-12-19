import { screen } from '@testing-library/react';
import { Network } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { SidebarProvider } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { renderWithIntl } from '@/lib/client/test-utils';
import { STAFF_NAV, filterNav, isNavItemActive } from '@/navigation';
import { SidebarNavItem } from './sidebar-nav-item';

let pathname = '/prefixes/5';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));

function renderItem(href: string, match?: 'exact' | 'prefix') {
  return renderWithIntl(
    <TooltipProvider>
      <SidebarProvider>
        <ul>
          <SidebarNavItem
            href={href}
            match={match}
            label="Prefixe"
            icon={<Network aria-hidden />}
          />
        </ul>
      </SidebarProvider>
    </TooltipProvider>,
  );
}

describe('SidebarNavItem', () => {
  it('markiert den aktiven Eintrag (Präfix) mit aria-current', () => {
    pathname = '/prefixes/5';
    renderItem('/prefixes');
    expect(screen.getByRole('link', { name: 'Prefixe' })).toHaveAttribute('aria-current', 'page');
  });

  it('markiert andere Einträge nicht', () => {
    pathname = '/customers';
    renderItem('/prefixes');
    expect(screen.getByRole('link', { name: 'Prefixe' })).not.toHaveAttribute('aria-current');
  });

  it('verwendet für „exact“ nur den genauen Pfad', () => {
    pathname = '/vpn/conflicts';
    renderItem('/vpn', 'exact');
    expect(screen.getByRole('link')).not.toHaveAttribute('aria-current');
  });

  it('stimmt für alle Einträge der Navigationsdaten mit isNavItemActive überein', () => {
    const items = filterNav(STAFF_NAV, ['prefix.read', 'vpn.read']).flatMap((g) => g.items);
    for (const item of items) {
      for (const path of ['/', item.href, `${item.href}/1`]) {
        pathname = path;
        const { unmount } = renderItem(item.href, item.match);
        const active = screen.getByRole('link').getAttribute('aria-current') === 'page';
        expect(active, `${item.id} @ ${path}`).toBe(isNavItemActive(item, path));
        unmount();
      }
    }
  });
});
