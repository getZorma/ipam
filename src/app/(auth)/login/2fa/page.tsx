import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { safeReturnTo } from '@/server/auth/csrf';
import { hasPendingSecondFactor } from '@/server/auth/login-service';
import { SecondFactorForm } from './second-factor-form';

// Zweiter Faktor (AP-B1): nur während eines laufenden Login-Vorgangs erreichbar.
export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.secondFactor');
  return { title: t('title') };
}

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export default async function SecondFactorPage({ searchParams }: PageProps<'/login/2fa'>) {
  const [t, params, pending] = await Promise.all([
    getTranslations('auth.secondFactor'),
    searchParams,
    hasPendingSecondFactor(),
  ]);
  // Abgelaufen, verworfen (5 Fehlversuche) oder nie begonnen: zurück zum Login.
  if (!pending) redirect('/login');

  const returnTo = safeReturnTo(first(params.returnTo), '') || undefined;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
      </div>
      <SecondFactorForm returnTo={returnTo} />
      <Link
        href="/login"
        className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        {t('back')}
      </Link>
    </div>
  );
}
