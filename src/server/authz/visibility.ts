/**
 * `Visibility` – Sichtbarkeitsobjekt für alle lesenden Repo-Funktionen (Plan A §2.4).
 *
 * Der Typ ist per `unique symbol` gebrandet und kann nur in dieser Datei erzeugt werden.
 * Jede lesende Repo-Funktion verlangt ihn und leitet daraus ihre Filterbedingung ab – ein
 * ungefilterter Lesezugriff lässt sich so nicht versehentlich schreiben.
 *
 * AP-00 liefert die Grundfassung; Besitzer ist AP-02.
 */
import 'server-only';
import type { Actor } from './types';

declare const visibilityBrand: unique symbol;

type Id = number;

export type Visibility = { readonly [visibilityBrand]: true } & (
  | {
      /** Betreiber mit globalem Scope bzw. Systemkontext: keine Einschränkung. */
      readonly kind: 'all';
      /** Nur bei `systemVisibility()` gesetzt. */
      readonly systemReason?: string;
    }
  | {
      /**
       * Betreiber mit Standort-Scope: Objekte der eigenen Standorte sowie standortlose
       * Objekte (Kontext). Filter: `site_id IN (…) OR site_id IS NULL`.
       */
      readonly kind: 'sites';
      readonly siteIds: readonly Id[];
    }
  | {
      /**
       * Kundenbenutzer. Filter Prefixe: `effective_customer_id IN (…)` oder Netz enthält eine
       * dem Kunden einzeln zugewiesene Adresse (geteiltes Netz). Filter Adressen:
       * `ip.customer_id IN (…)` oder Netz gehört dem Kunden.
       */
      readonly kind: 'customers';
      readonly customerIds: readonly Id[];
    }
  | {
      /** Keine Rollen: sieht nichts. */
      readonly kind: 'none';
    }
);

const brand = <T extends object>(value: T) => value as T & { readonly [visibilityBrand]: true };

/** Sichtbarkeit eines Akteurs aus seinen Grants. */
export function visibilityFor(actor: Actor): Visibility {
  if (actor.type === 'customer') {
    const customerIds = [
      ...new Set(
        actor.grants.flatMap((g) => (g.scope.type === 'customer' ? [g.scope.customerId] : [])),
      ),
    ];
    return customerIds.length ? brand({ kind: 'customers', customerIds }) : brand({ kind: 'none' });
  }
  if (actor.grants.some((g) => g.scope.type === 'global')) return brand({ kind: 'all' });
  const siteIds = [
    ...new Set(actor.grants.flatMap((g) => (g.scope.type === 'site' ? [g.scope.siteId] : []))),
  ];
  return siteIds.length ? brand({ kind: 'sites', siteIds }) : brand({ kind: 'none' });
}

/**
 * Ungefilterte Sicht für Systemkontexte (Migration, Jobs, Login). Jeder Aufruf nennt den
 * Grund – per Suche nach `systemVisibility(` auffindbar und im Review prüfbar.
 */
export function systemVisibility(reason: string): Visibility {
  if (!reason.trim()) throw new Error('systemVisibility() verlangt eine Begründung');
  return brand({ kind: 'all', systemReason: reason });
}

/** Ist ein Kunde für diese Sicht sichtbar? (Hilfsfunktion für Service-Prüfungen.) */
export function seesCustomer(visibility: Visibility, customerId: Id): boolean {
  switch (visibility.kind) {
    case 'all':
    case 'sites':
      return true;
    case 'customers':
      return visibility.customerIds.includes(customerId);
    case 'none':
      return false;
  }
}
