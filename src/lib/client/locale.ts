/** Sprachwahl im Browser: Cookie `ipam_locale` (wird von `src/i18n/request.ts` gelesen). */
import { LOCALE_COOKIE, type Locale } from '@/i18n/config';

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Setzt das Sprach-Cookie; die Seite muss danach neu geladen (`router.refresh()`) werden. */
export function writeLocaleCookie(locale: Locale, doc: Pick<Document, 'cookie'> = document): void {
  doc.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax`;
}
