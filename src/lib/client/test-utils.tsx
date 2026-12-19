/**
 * Hilfen für Komponententests (`*.test.tsx`, jsdom): Rendern mit next-intl und die
 * Browser-APIs, die Radix/shadcn voraussetzen, in jsdom aber fehlen.
 */
import { type RenderOptions, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement, ReactNode } from 'react';
import type { Locale } from '@/i18n/config';
import de from '@/i18n/messages/de';
import en from '@/i18n/messages/en';

const catalogs = { de, en } as const;

function installBrowserStubs(): void {
  if (typeof window === 'undefined') return;
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  }
  if (!('ResizeObserver' in window)) {
    class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;
  }
  const proto = window.HTMLElement.prototype;
  proto.scrollIntoView ??= () => {};
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => {};
  proto.releasePointerCapture ??= () => {};
}
installBrowserStubs();

export function IntlWrapper({ children, locale = 'de' }: { children: ReactNode; locale?: Locale }) {
  return (
    <NextIntlClientProvider locale={locale} messages={catalogs[locale]} timeZone="Europe/Berlin">
      {children}
    </NextIntlClientProvider>
  );
}

export function renderWithIntl(
  ui: ReactElement,
  options: Omit<RenderOptions, 'wrapper'> & { locale?: Locale } = {},
) {
  const { locale, ...rest } = options;
  return render(ui, {
    wrapper: ({ children }) => <IntlWrapper locale={locale}>{children}</IntlWrapper>,
    ...rest,
  });
}
