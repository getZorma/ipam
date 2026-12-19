import { AppShell } from '@/components/layout/app-shell';
import { PORTAL_NAV, STAFF_NAV } from '@/navigation';
import { requireAnyPage } from '@/server/authz/actor';
import { listPermissions } from '@/server/authz/can';

/** Konto-Seiten für beide Zielgruppen; der Rahmen richtet sich nach dem Benutzertyp. Besitzer: AP-05. */
export default async function AccountLayout({ children }: LayoutProps<'/account'>) {
  const actor = await requireAnyPage();
  const staff = actor.type === 'staff';
  return (
    <AppShell
      audience={staff ? 'staff' : 'portal'}
      nav={staff ? STAFF_NAV : PORTAL_NAV}
      permissions={listPermissions(actor)}
      userLabel={actor.displayName}
    >
      {children}
    </AppShell>
  );
}
