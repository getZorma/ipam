import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { getAuthContext } from '@/server/auth/context';
import { entraService } from '@/server/auth/entra-service';
import { RETURN_TO_COOKIE, safeReturnTo } from '@/server/auth/csrf';
import { isDevAuthEnabled } from '@/server/auth/dev-auth';
import { homePathFor, loginService } from '@/server/auth/login-service';
import { LoginForm } from './login-form';

// Login-Seite (AP-B1): lokaler Login ist immer möglich; „Mit Microsoft anmelden“ erscheint nur
// bei aktivem Entra. Bei einer E-Mail-Domain aus den Domain-Hinweisen leitet das Formular direkt
// zu Microsoft (mit Rückweg zum Passwort-Login – Notfallzugang).
export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.login');
  return { title: t('title') };
}

/** Akteure der Dev-Attrappe aus AP-00 (nur mit `IPAM_DEV_AUTH=1` außerhalb der Produktion). */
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

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const [t, context, options, params, cookieStore] = await Promise.all([
    getTranslations('auth.login'),
    getAuthContext(),
    loginService.loginOptions(),
    searchParams,
    cookies(),
  ]);

  // Rücksprungziel: ausdrücklich in der URL oder vom Proxy gemerkt – immer nur ein relativer Pfad.
  const returnTo =
    safeReturnTo(first(params.returnTo) ?? cookieStore.get(RETURN_TO_COOKIE)?.value, '') ||
    undefined;

  // Wer bereits (echt) angemeldet ist, braucht die Seite nicht. Die Dev-Attrappe bleibt
  // ausgenommen, damit sich der Akteur hier wechseln lässt.
  if (context && !context.devGrants) redirect(returnTo ?? homePathFor(context.userType));

  const devAuth = isDevAuthEnabled();
  // Domains mit direkter Weiterleitung zu Microsoft (leer, wenn Entra aus ist).
  const entraDomainHints = options.entra ? await entraService.domainHints() : [];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
      </div>

      {first(params.error) === 'entra_unavailable' ? (
        <Alert role="status" data-testid="login-notice">
          <AlertDescription>{t('entraUnavailable')}</AlertDescription>
        </Alert>
      ) : null}

      <LoginForm
        returnTo={returnTo}
        entraEnabled={options.entra}
        entraDomainHints={entraDomainHints}
      />

      {devAuth ? (
        <div className="flex flex-col gap-2 border-t pt-4" data-testid="dev-login">
          <p className="text-sm font-medium">{t('devTitle')}</p>
          {context?.devGrants ? (
            <p className="text-sm text-muted-foreground">
              {t('devActive', { name: context.displayName })}{' '}
              <a
                className="text-primary underline-offset-4 hover:underline"
                href="/api/dev/login?as=none"
              >
                {t('devLogout')}
              </a>
            </p>
          ) : null}
          <ul className="flex flex-col gap-1 text-sm">
            {DEV_ACTORS.map(([label, spec]) => (
              <li key={spec}>
                {/* Kein <Link>: Der Route Handler setzt ein Cookie und leitet weiter. */}
                <a
                  className="text-primary underline-offset-4 hover:underline"
                  href={`/api/dev/login?as=${encodeURIComponent(spec)}`}
                >
                  {label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
