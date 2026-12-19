/**
 * Hilfen der Integrationstests von AP-09 (Adress-Service).
 */
import { and, eq } from 'drizzle-orm';
import { expect } from 'vitest';
import type { Actor } from '@/server/authz/types';
import { getDb } from '@/server/db/client';
import { assignmentHistory, auditLog, ipAddresses } from '@/server/db/schema';
import {
  type TenantFixture,
  createAddress,
  createDhcpRange,
  createGateway,
  createNetwork,
} from '@tests/factories';

let netCounter = 100;

/**
 * Frisches /24 unter dem Standort-A-Container (10.1.<n>.0/24) mit Gateway .1 – für Tests,
 * die Daten verändern. Optional einem Kunden zugewiesen und mit DHCP-Bereich .200–.220.
 */
export async function freshNetwork(
  f: TenantFixture,
  options: { customerId?: number | null; dhcp?: boolean } = {},
) {
  const n = netCounter++;
  const network = await createNetwork(`10.1.${n}.0/24`, {
    parentId: f.siteAContainer.id,
    siteId: f.siteA.id,
    customerId: options.customerId ?? null,
  });
  const gateway = await createGateway(network.id, `10.1.${n}.1`);
  const dhcp = options.dhcp
    ? await createDhcpRange(network.id, `10.1.${n}.200`, `10.1.${n}.220`)
    : null;
  const ip = (host: number) => `10.1.${n}.${host}`;
  return { network, gateway, dhcp, ip, n };
}

export async function addressRow(id: number) {
  const [row] = await getDb().select().from(ipAddresses).where(eq(ipAddresses.id, id));
  return row ?? null;
}

export async function auditEntries(entityId: number, action?: string) {
  return getDb()
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entityType, 'address'),
        eq(auditLog.entityId, entityId),
        action ? eq(auditLog.action, action) : undefined,
      ),
    );
}

export async function openAssignments(addressId: number) {
  return getDb()
    .select()
    .from(assignmentHistory)
    .where(eq(assignmentHistory.ipAddressId, addressId));
}

/** Erwarteter Fehler mit Code (und optional Status). */
export async function expectError(promise: Promise<unknown>, code: string, status?: number) {
  await expect(promise).rejects.toMatchObject(status ? { code, status } : { code });
}

export function label(actor: Actor): string {
  return actor.grants.map((g) => `${g.role}@${g.scope.type}`).join(',');
}

export { createAddress };
