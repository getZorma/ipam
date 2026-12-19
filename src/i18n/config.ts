/** i18n-Grundkonfiguration: Deutsch ist Standard, Englisch vorbereitet. Keine Sprach-Präfixe in URLs. */
import { DEFAULT_LOCALE, LOCALES, type Locale } from '@/server/contracts/users';

export { DEFAULT_LOCALE, LOCALES, type Locale };

/** Cookie, in dem die gewählte Sprache steht (Vorrang vor `users.locale` hat der Benutzer selbst). */
export const LOCALE_COOKIE = 'ipam_locale';

export const isLocale = (value: string | undefined | null): value is Locale =>
  !!value && (LOCALES as readonly string[]).includes(value);

/**
 * Namespaces = eine Messages-Datei je Bereich (vermeidet Merge-Konflikte). Jede Datei gehört
 * genau einem Arbeitspaket – siehe docs/ARBEITSPAKETE.md. Neue Namespaces legt der Koordinator an.
 */
export const MESSAGE_NAMESPACES = [
  'common',
  'nav',
  'errors',
  'auth',
  'account',
  'dashboard',
  'sites',
  'vlans',
  'customers',
  'prefixes',
  'networks',
  'addresses',
  'assignments',
  'users',
  'audit',
  'search',
  'importExport',
  'portal',
  'adminAuth',
  'system',
  'vpn',
] as const;
export type MessageNamespace = (typeof MESSAGE_NAMESPACES)[number];
