/**
 * Aktiver Kunde im Portal (Kundenumschalter). Benutzer mit Rollen bei mehreren Kunden
 * (Reseller) wählen den Kunden, dessen Netze und Adressen sie gerade sehen. Die Wahl steht im
 * Cookie `ipam_customer` – sie ist nur eine Bedienhilfe: Der Server prüft sie bei jedem
 * Zugriff gegen die Rollen des Akteurs und fällt sonst auf den Heimat-Mandanten zurück.
 * Rechte und Sichtbarkeit setzen weiterhin die Services durch.
 */
import type { CustomerActor } from '@/server/authz/types';

export const ACTIVE_CUSTOMER_COOKIE = 'ipam_customer';

/** Kunden, für die der Akteur eine Rolle hat (Heimat-Mandant zuerst, ohne Doppelte). */
export function customerIdsOf(actor: CustomerActor): number[] {
  const ids = new Set<number>([actor.customerId]);
  for (const grant of actor.grants) {
    if (grant.scope.type === 'customer') ids.add(grant.scope.customerId);
  }
  return [...ids];
}

/** Aktiver Kunde: Cookie-Wert, sofern der Akteur dort eine Rolle hat – sonst der Heimat-Mandant. */
export function resolveActiveCustomerId(
  actor: CustomerActor,
  cookieValue: string | undefined | null,
): number {
  const wanted = Number(cookieValue);
  return Number.isInteger(wanted) && customerIdsOf(actor).includes(wanted)
    ? wanted
    : actor.customerId;
}
