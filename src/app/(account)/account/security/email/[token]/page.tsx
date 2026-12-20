import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/common/page-header';
import { requireAnyPage } from '@/server/authz/actor';
import { ConfirmEmail } from './confirm-email';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('account.emailConfirm');
  return { title: t('title'), referrer: 'no-referrer', robots: { index: false, follow: false } };
}

/** `/account/security/email/[token]` (AP-B3): Link aus der Bestätigungsmail an die neue Adresse. */
export default async function ConfirmEmailPage({
  params,
}: PageProps<'/account/security/email/[token]'>) {
  await requireAnyPage();
  const { token } = await params;
  const t = await getTranslations('account.emailConfirm');
  return (
    <section className="flex max-w-xl flex-col gap-4">
      <PageHeader title={t('title')} description={t('description')} />
      <ConfirmEmail token={token} />
    </section>
  );
}
