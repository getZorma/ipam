import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { getAccountSecurity, isMailConfigured } from '@/server/auth/account-service';
import { requireAnyPage } from '@/server/authz/actor';
import { listPermissions } from '@/server/authz/can';
import { matrixRow } from '@/server/authz/permissions';
import { ApiTokensCard } from './_components/api-tokens-card';
import { EmailCard } from './_components/email-card';
import { IdentitiesCard } from './_components/identities-card';
import { PasswordCard } from './_components/password-card';
import { SessionsCard } from './_components/sessions-card';
import { TotpCard } from './_components/totp-card';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  const t = await getTranslations('account.security');
  return { title: t('title') };
}

/** Zeitpunkt der Anfrage (außerhalb der Render-Funktion – Reinheitsregel). */
const requestTime = () => Date.now();

/** `/account/security` (AP-B3): eigenes Konto – beide Zielgruppen. */
export default async function AccountSecurityPage({
  searchParams,
}: PageProps<'/account/security'>) {
  const actor = await requireAnyPage();
  const params = await searchParams;
  const t = await getTranslations('account.security');
  const data = await getAccountSecurity(actor);
  const scopeOptions = listPermissions(actor)
    .filter((permission) => !matrixRow(permission).tokenForbidden)
    .map((permission) => ({ permission, label: matrixRow(permission).label }));
  const entraError = typeof params.entraError === 'string' ? params.entraError : null;

  return (
    <section className="flex max-w-4xl flex-col gap-6" data-testid="account-security">
      <PageHeader title={t('title')} description={t('description')} />
      <EmailCard
        email={data.email}
        customer={data.customer?.label ?? null}
        mailConfigured={isMailConfigured()}
      />
      <PasswordCard hasPassword={data.hasPassword} changedAt={data.passwordChangedAt} />
      <TotpCard status={data.totp} highlight={params.setup === 'totp'} />
      <IdentitiesCard
        identities={data.identities}
        entraAvailable={data.entraAvailable}
        hasPassword={data.hasPassword}
        entraError={entraError}
        justLinked={params.linked === '1'}
      />
      <SessionsCard sessions={data.sessions} />
      <ApiTokensCard tokens={data.apiTokens} scopeOptions={scopeOptions} now={requestTime()} />
    </section>
  );
}
