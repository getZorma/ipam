/**
 * Wiederverwendbare Mandantentest-Hilfe (AP-10): Sieht ein Kunde ein Netz bzw. eine Adresse
 * gerade? Geprüft über dieselben Sichtbarkeitsfilter wie alle Services (AP-00/AP-02).
 *
 *   await expectCustomerVisibility(customerB.id, { prefixId: net.id }, true);
 *   await assignmentService.releasePrefix(actor, net.id, {});
 *   await expectCustomerVisibility(customerB.id, { prefixId: net.id }, false);
 */
import { expect } from 'vitest';
import { visibilityFor } from '@/server/authz/visibility';
import { findAddress, findPrefix, readDb } from '@/server/repo/base';
import { customerActor } from '@tests/factories';

export async function customerSees(
  customerId: number,
  target: { prefixId: number } | { addressId: number },
): Promise<boolean> {
  const visibility = visibilityFor(customerActor('customer_user', customerId));
  if ('prefixId' in target) {
    return (await findPrefix(readDb(), visibility, target.prefixId)) !== null;
  }
  return (await findAddress(readDb(), visibility, target.addressId)) !== null;
}

export async function expectCustomerVisibility(
  customerId: number,
  target: { prefixId: number } | { addressId: number },
  visible: boolean,
): Promise<void> {
  expect(
    await customerSees(customerId, target),
    `Kunde ${customerId} ${visible ? 'sieht' : 'sieht nicht'} ${JSON.stringify(target)}`,
  ).toBe(visible);
}
