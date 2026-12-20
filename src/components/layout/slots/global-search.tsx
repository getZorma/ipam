import { GlobalSearchInput } from '@/components/ipam/search/global-search-input';

/**
 * Layout-Slot (AP-00). Besitzer: AP-15.
 * Globales Suchfeld in der Kopfzeile der Betreiber-Oberfläche.
 * Die Layouts binden diesen Slot fest ein; das zuständige Paket ersetzt nur den Inhalt dieser
 * Datei (Export-Name und Props bleiben), damit Layout und Fachpaket nicht dieselbe Datei ändern.
 */
export function GlobalSearchSlot() {
  return <GlobalSearchInput />;
}
