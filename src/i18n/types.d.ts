import type messages from './messages/de';
import type { Locale } from './config';

// Typisierte Übersetzungsschlüssel: Deutsch ist die Referenz; `tests/unit/i18n.test.ts`
// stellt sicher, dass Englisch dieselben Schlüssel hat.
declare module 'next-intl' {
  interface AppConfig {
    Locale: Locale;
    Messages: typeof messages;
  }
}
