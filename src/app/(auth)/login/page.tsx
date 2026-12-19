import Link from 'next/link';
import { PlaceholderPage } from '@/components/layout/placeholder-page';
import { isDevAuthEnabled } from '@/server/auth/dev-auth';

// Platzhalter aus AP-00 – Besitzer: AP-B1 (Login-Seite: lokal immer, „Mit Microsoft anmelden“
// nur bei konfiguriertem Entra).
export const metadata = { title: 'Anmelden' };
export const dynamic = 'force-dynamic';

const DEV_ACTORS = [
  ['Superadmin', 'superadmin'],
  ['Netzadmin (global)', 'netadmin'],
  ['Netzadmin (Standort 1)', 'netadmin@site:1'],
  ['Operator (global)', 'operator'],
  ['Nur lesen (global)', 'readonly'],
  ['Kunde-Admin (Kunde 1)', 'customer_admin@customer:1'],
  ['Kunde-Benutzer (Kunde 1)', 'customer_user@customer:1'],
  ['Kunde lesend (Kunde 1)', 'readonly@customer:1'],
] as const;

export default function LoginPage() {
  return (
    <div className="flex flex-col gap-6">
      <PlaceholderPage title="Anmelden" owner="AP-B1" />
      {isDevAuthEnabled() ? (
        <div className="flex flex-col gap-2" data-testid="dev-login">
          <p className="text-sm font-medium">Entwicklungs-Anmeldung (IPAM_DEV_AUTH=1)</p>
          <ul className="flex flex-col gap-1 text-sm">
            {DEV_ACTORS.map(([label, spec]) => (
              <li key={spec}>
                <Link
                  className="text-primary underline-offset-4 hover:underline"
                  href={`/api/dev/login?as=${encodeURIComponent(spec)}`}
                  prefetch={false}
                >
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
