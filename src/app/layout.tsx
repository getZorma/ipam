import './globals.css';
import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { Providers } from '@/components/providers';

export const metadata: Metadata = {
  title: { default: 'Zorma IPAM', template: '%s · Zorma IPAM' },
  description: 'IP-Adressverwaltung mit Kundenportal',
  icons: { icon: '/icon.svg' },
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: LayoutProps<'/'>) {
  const locale = await getLocale();
  // Nonce aus der CSP-Middleware (AP-B1), damit das Inline-Skript von next-themes laufen darf.
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang={locale} suppressHydrationWarning>
      <body className="min-h-svh bg-background font-sans text-foreground antialiased">
        <NextIntlClientProvider>
          <Providers nonce={nonce}>{children}</Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
