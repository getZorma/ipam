import { cookies } from 'next/headers';
import {
  ACTIVE_CUSTOMER_COOKIE,
  customerIdsOf,
  resolveActiveCustomerId,
} from '@/components/ipam/portal/active-customer';
import { CustomerSwitcherSelect } from '@/components/ipam/portal/customer-switcher-select';
import { getActor } from '@/server/authz/actor';
import type { CustomerCustomerDto } from '@/server/contracts/customers';
import { withMockFallback } from '@/server/mocks/fallback';
import { customerService } from '@/server/services/customer';

/**
 * Layout-Slot (AP-00). Besitzer: AP-14.
 * Kundenumschalter im Portal für Benutzer mit Rollen bei mehreren Kunden (Reseller).
 * Bei nur einem Kunden erscheint nichts. Die Layouts binden diesen Slot fest ein; das
 * zuständige Paket ersetzt nur den Inhalt dieser Datei (Export-Name und Props bleiben).
 */
export async function CustomerSwitcherSlot() {
  const actor = await getActor();
  if (!actor || actor.type !== 'customer') return null;
  if (customerIdsOf(actor).length < 2) return null;

  const activeId = resolveActiveCustomerId(
    actor,
    (await cookies()).get(ACTIVE_CUSTOMER_COOKIE)?.value,
  );
  const customers = await withMockFallback<CustomerCustomerDto[]>(
    () => customerService.listAll(actor),
    () =>
      customerIdsOf(actor).map((id) => ({ id, customerNo: `K${10000 + id}`, name: `Kunde ${id}` })),
  );
  if (customers.length < 2) return null;
  return <CustomerSwitcherSelect customers={customers} activeId={activeId} />;
}
