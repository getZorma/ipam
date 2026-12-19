import { cookies } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale } from './config';

/**
 * next-intl ohne Sprach-Präfix in der URL: Die Sprache kommt aus dem Cookie `ipam_locale`
 * (gesetzt beim Login aus `users.locale` bzw. über den Sprachumschalter), sonst Deutsch.
 */
export default getRequestConfig(async () => {
  const fromCookie = (await cookies()).get(LOCALE_COOKIE)?.value;
  const locale = isLocale(fromCookie) ? fromCookie : DEFAULT_LOCALE;
  const messages = (await import(`./messages/${locale}/index.ts`)).default;
  return { locale, messages, timeZone: 'Europe/Berlin' };
});
