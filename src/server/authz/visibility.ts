/**
 * `Visibility` – Sichtbarkeitsobjekt für alle lesenden Repo-Funktionen (Plan A §2.4).
 *
 * Der Typ ist per `unique symbol` gebrandet und kann nur in dieser Datei erzeugt werden.
 * Jede lesende Repo-Funktion verlangt ihn und leitet daraus ihre Filterbedingung ab – ein
 * ungefilterter Lesezugriff lässt sich so nicht versehentlich schreiben.
 *
 * Besitzer: AP-02.
 */
import 'server-only';
import { isValidRoleScope } from './roles';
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

/**
 * Zusätzlich zum Typ-Brand führt diese Datei Buch über jedes erzeugte Objekt. Die
 * Sichtbarkeitsfilter prüfen mit {@link assertVisibility}, dass ein Objekt wirklich von hier
 * stammt – ein per `as Visibility` gecastetes Literal wird zur Laufzeit abgelehnt.
 * Das Register liegt auf `globalThis`, damit es mehrfach geladene Modulinstanzen
 * (Bundles je Route) gemeinsam nutzen.
 */
const REGISTRY_KEY = Symbol.for('zorma-ipam.visibility-registry');
const registry: WeakSet<object> = ((globalThis as Record<symbol, unknown>)[REGISTRY_KEY] ??=
  new WeakSet<object>()) as WeakSet<object>;

function brand<T extends object>(value: T): Readonly<T> & { readonly [visibilityBrand]: true } {
  const frozen = Object.freeze(value);
  registry.add(frozen);
  return frozen as Readonly<T> & { readonly [visibilityBrand]: true };
}

const uniqueIds = (ids: readonly Id[]): readonly Id[] =>
  Object.freeze([...new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0))]);

/**
 * Sichtbarkeit eines Akteurs aus seinen Grants.
 *
 * Es zählen nur Grants, die zum Benutzertyp passen (`isValidRoleScope()`): Ein Kundenkonto
 * bekommt nie eine Betreibersicht, auch wenn fälschlich ein globaler Grant an ihm hinge –
 * und umgekehrt. Ohne passenden Grant ist die Sicht leer (`none`).
 */
export function visibilityFor(actor: Actor): Visibility {
  const grants = actor.grants.filter((g) => isValidRoleScope(actor.type, g.role, g.scope.type));
  if (actor.type === 'customer') {
    const customerIds = uniqueIds(
      grants.flatMap((g) => (g.scope.type === 'customer' ? [g.scope.customerId] : [])),
    );
    return customerIds.length ? brand({ kind: 'customers', customerIds }) : brand({ kind: 'none' });
  }
  if (actor.type !== 'staff') return brand({ kind: 'none' });
  if (grants.some((g) => g.scope.type === 'global')) return brand({ kind: 'all' });
  const siteIds = uniqueIds(
    grants.flatMap((g) => (g.scope.type === 'site' ? [g.scope.siteId] : [])),
  );
  return siteIds.length ? brand({ kind: 'sites', siteIds }) : brand({ kind: 'none' });
}

/**
 * Ungefilterte Sicht für Systemkontexte (Migration, Jobs, Login). Jeder Aufruf nennt den
 * Grund – per Suche nach `systemVisibility(` auffindbar und im Review prüfbar.
 */
export function systemVisibility(reason: string): Visibility {
  if (typeof reason !== 'string' || !reason.trim()) {
    throw new Error('systemVisibility() verlangt eine Begründung');
  }
  return brand({ kind: 'all', systemReason: reason });
}

/** Stammt das Objekt aus {@link visibilityFor} bzw. {@link systemVisibility}? */
export function isVisibility(value: unknown): value is Visibility {
  return typeof value === 'object' && value !== null && registry.has(value);
}

/**
 * Laufzeitprüfung für den Repo-Layer: lehnt alles ab, was nicht in dieser Datei erzeugt wurde
 * (fehlendes Argument, gecastetes Literal, Kopie per Spread).
 */
export function assertVisibility(value: unknown): asserts value is Visibility {
  if (!isVisibility(value)) {
    throw new Error(
      'Ungültiges Visibility-Objekt: nur visibilityFor(actor) oder systemVisibility(grund) verwenden',
    );
  }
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
