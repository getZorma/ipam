/** Hilfen für Komponententests der Adress-/Netz-Komponenten (nicht im Produktivcode verwendet). */
import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement } from 'react';
import de from '@/i18n/messages/de';
import en from '@/i18n/messages/en';

export function renderWithIntl(ui: ReactElement, locale: 'de' | 'en' = 'de') {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === 'de' ? de : en}
      timeZone="Europe/Berlin"
    >
      {ui}
    </NextIntlClientProvider>,
  );
}

// jsdom kennt diese APIs nicht, Radix (Menüs, Auswahl) setzt sie voraus.
if (typeof window !== 'undefined') {
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.setPointerCapture ??= () => undefined;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
