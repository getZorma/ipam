import { AppShell } from '@/components/layout/app-shell';
import { STAFF_NAV } from '@/navigation';
import { requireStaffPage } from '@/server/authz/actor';
import { listPermissions } from '@/server/authz/can';

/**
 * Betreiber-Oberfläche – nur Benutzertyp `staff`. Die Prüfung hier dient der Bedienführung;
 * maßgeblich sind die Prüfungen in den Services (Plan A §2.4). Besitzer: AP-05.
 */
export default async function StaffLayout({ children }: LayoutProps<'/'>) {
  const actor = await requireStaffPage();
  return (
    <AppShell
      audience="staff"
      nav={STAFF_NAV}
      permissions={listPermissions(actor)}
      userLabel={actor.displayName}
    >
      {children}
    </AppShell>
  );
}
