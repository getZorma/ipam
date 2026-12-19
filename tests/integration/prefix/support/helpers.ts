/** Kleine Helfer der Integrationstests von AP-07/AP-08. */
import { and, asc, eq, isNull } from 'drizzle-orm';
import { expect } from 'vitest';
import { getDb } from '@/server/db/client';
import { auditLog, ipAddresses, networkGateways, prefixes } from '@/server/db/schema';

/** Erwartet einen `AppError` mit diesem Fehlercode. */
export async function expectCode(promise: Promise<unknown>, code: string): Promise<unknown> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught, `erwartet: Fehler ${code}`).toBeDefined();
  expect((caught as { code?: string }).code, String(caught)).toBe(code);
  return caught;
}

export async function prefixByCidr(cidr: string) {
  const [row] = await getDb()
    .select()
    .from(prefixes)
    .where(and(eq(prefixes.cidr, cidr), isNull(prefixes.deletedAt)));
  return row ?? null;
}

export async function prefixById(id: number) {
  const [row] = await getDb().select().from(prefixes).where(eq(prefixes.id, id));
  return row!;
}

/** `cidr → cidr des Elternprefix` für alle aktiven Prefixe einer Familie. */
export async function parentMap(family: 4 | 6): Promise<Record<string, string | null>> {
  const rows = await getDb()
    .select()
    .from(prefixes)
    .where(and(eq(prefixes.family, family), isNull(prefixes.deletedAt)))
    .orderBy(asc(prefixes.start), asc(prefixes.prefixLen));
  const byId = new Map(rows.map((r) => [r.id, r.cidr]));
  return Object.fromEntries(
    rows.map((r) => [r.cidr, r.parentId === null ? null : (byId.get(r.parentId) ?? '?')]),
  );
}

export async function auditFor(entityId: number, action?: string) {
  const rows = await getDb()
    .select()
    .from(auditLog)
    .where(eq(auditLog.entityId, entityId))
    .orderBy(asc(auditLog.id));
  return action ? rows.filter((r) => r.action === action) : rows;
}

export async function addressesOf(networkId: number) {
  return getDb()
    .select()
    .from(ipAddresses)
    .where(eq(ipAddresses.prefixId, networkId))
    .orderBy(asc(ipAddresses.address));
}

export async function gatewayRowsOf(networkId: number) {
  return getDb()
    .select()
    .from(networkGateways)
    .where(eq(networkGateways.prefixId, networkId))
    .orderBy(asc(networkGateways.sort), asc(networkGateways.id));
}
