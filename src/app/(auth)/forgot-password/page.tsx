import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { isMailConfigured } from '@/server/auth/account-service';
import { ForgotForm } from './_components/forgot-form';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  const t = await getTranslations('account.forgot');
  return { title: t('title') };
}

/** `/forgot-password` (AP-B3): keine Enumeration – die Antwort ist immer dieselbe. */
export default async function ForgotPasswordPage() {
  const t = await getTranslations('account.forgot');
  return (
    <div className="flex flex-col gap-6" data-testid="forgot-page">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('description')}</p>
      </div>
      {isMailConfigured() ? (
        <ForgotForm />
      ) : (
        <p className="text-sm text-muted-foreground">{t('noSmtp')}</p>
      )}
      <Link href="/login" className="text-sm text-primary underline-offset-4 hover:underline">
        {t('backToLogin')}
      </Link>
    </div>
  );
}
