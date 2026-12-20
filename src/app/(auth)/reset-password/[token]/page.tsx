import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { SetPasswordForm } from '@/app/(account)/account/security/_components/set-password-form';
import { buttonVariants } from '@/components/ui/button';
import { accountService } from '@/server/auth/account-service';
import { resetPasswordAction } from './actions';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('account.reset');
  return { title: t('title'), referrer: 'no-referrer', robots: { index: false, follow: false } };
}

/** `/reset-password/[token]` (AP-B3). Das Token wird erst beim Absenden verbraucht. */
export default async function ResetPasswordPage({ params }: PageProps<'/reset-password/[token]'>) {
  const { token } = await params;
  const t = await getTranslations('account.reset');
  const preview = await accountService.peekToken(token, 'password_reset');

  return (
    <div className="flex flex-col gap-6" data-testid="reset-page">
      <h1 className="text-xl font-semibold tracking-tight">{t('title')}</h1>
      {preview ? (
        <>
          <p className="text-sm text-muted-foreground">
            {t('description', { email: preview.email })}
          </p>
          <SetPasswordForm mode="reset" token={token} action={resetPasswordAction} />
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="token-invalid">
            {t('invalid')}
          </p>
          <Link href="/forgot-password" className={buttonVariants({ variant: 'outline' })}>
            {t('requestNew')}
          </Link>
        </>
      )}
    </div>
  );
}
