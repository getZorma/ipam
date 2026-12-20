import 'server-only';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import {
  ACTIVE_CUSTOMER_COOKIE,
  resolveActiveCustomerId,
} from '@/components/ipam/portal/active-customer';
import type { CustomerActor } from '@/server/authz/types';
import { idParamsSchema } from '@/server/contracts/common';
import { NotFoundError } from '@/server/errors';

/** Pfad-Parameter `[id]` → ID; ungültig ⇒ 404. */
export async function parseIdParam(params: Promise<{ id: string }>): Promise<number> {
  const parsed = idParamsSchema.safeParse(await params);
  if (!parsed.success) notFound();
  return parsed.data.id;
}

/** Service-Aufruf; „nicht sichtbar“ (NotFoundError) wird zur 404-Seite. */
export async function orNotFound<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
}

/** Aktiver Kunde (Kundenumschalter), gegen die Rollen des Akteurs geprüft. */
export async function getActiveCustomerId(actor: CustomerActor): Promise<number> {
  return resolveActiveCustomerId(actor, (await cookies()).get(ACTIVE_CUSTOMER_COOKIE)?.value);
}

export const firstParam = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;
