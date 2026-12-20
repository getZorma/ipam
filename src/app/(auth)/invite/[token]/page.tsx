import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { SetPasswordForm } from '@/app/(account)/account/security/_components/set-password-form';
import { buttonVariants } from '@/components/ui/button';
import { accountService } from '@/server/auth/account-service';
import { acceptInviteAction } from './actions';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('account.invite');
  // Das Token steht in der URL – nie als Referrer weitergeben, nie indexieren.
  return { title: t('title'), referrer: 'no-referrer', robots: { index: false, follow: false } };
}

/** `/invite/[token]` (AP-B3): Einladung annehmen und Passwort setzen. Das Token wird erst beim Absenden verbraucht. */
export default async function InvitePage({ params }: PageProps<'/invite/[token]'>) {
  const { token } = await params;
  const t = await getTranslations('account.invite');
  const preview = await accountService.peekToken(token, 'invite');

  return (
    <div className="flex flex-col gap-6" data-testid="invite-page">
      <h1 className="text-xl font-semibold tracking-tight">{t('title')}</h1>
      {preview ? (
        <>
          <div className="flex flex-col gap-1">
            <p className="font-medium">{t('welcome', { name: preview.displayName })}</p>
            <p className="text-sm text-muted-foreground">
              {t('description', { email: preview.email })}
            </p>
          </div>
          <SetPasswordForm mode="invite" token={token} action={acceptInviteAction} />
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="token-invalid">
            {t('invalid')}
          </p>
          <Link href="/login" className={buttonVariants({ variant: 'outline' })}>
            {t('toLogin')}
          </Link>
        </>
      )}
    </div>
  );
}
