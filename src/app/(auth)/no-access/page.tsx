import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { buttonVariants } from '@/components/ui/button';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  const t = await getTranslations('adminAuth.noAccess');
  return { title: t('title') };
}

const REASONS = ['no_access', 'account_exists', 'disabled', 'error'] as const;
type Reason = (typeof REASONS)[number];

/** Ziel nach einem abgewiesenen Entra-Login (AP-B2). Zeigt nur feste Texte, nie Rohdaten. */
export default async function NoAccessPage({ searchParams }: PageProps<'/no-access'>) {
  const params = await searchParams;
  const t = await getTranslations('adminAuth.noAccess');
  const raw = typeof params.reason === 'string' ? params.reason : 'no_access';
  const reason: Reason = (REASONS as readonly string[]).includes(raw) ? (raw as Reason) : 'error';
  const code =
    reason === 'error' && typeof params.code === 'string' && /^[a-z_]{1,40}$/.test(params.code)
      ? params.code
      : null;

  return (
    <div className="flex flex-col gap-4" data-testid="no-access" data-reason={reason}>
      <h1 className="text-xl font-semibold tracking-tight">{t('title')}</h1>
      <p className="text-sm text-muted-foreground">{t(reason)}</p>
      {code ? (
        <p className="font-mono text-xs text-muted-foreground">{t('errorCode', { code })}</p>
      ) : null}
      <Link href="/login" className={buttonVariants({ variant: 'default' })}>
        {t('backToLogin')}
      </Link>
    </div>
  );
}
