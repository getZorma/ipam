import { AppShell } from '@/components/layout/app-shell';
import { PORTAL_NAV } from '@/navigation';
import { requirePortalPage } from '@/server/authz/actor';
import { listPermissions } from '@/server/authz/can';

/**
 * Kundenportal – nur Benutzertyp `customer`, reduzierte Navigation, keine Verwaltungsseiten.
 * Besitzer: AP-05 (Rahmen), AP-14 (Inhalte).
 */
export default async function PortalLayout({ children }: LayoutProps<'/portal'>) {
  const actor = await requirePortalPage();
  return (
    <AppShell
      audience="portal"
      nav={PORTAL_NAV}
      permissions={listPermissions(actor)}
      userLabel={actor.displayName}
    >
      {children}
    </AppShell>
  );
}
