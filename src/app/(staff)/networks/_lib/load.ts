import 'server-only';
import { notFound } from 'next/navigation';
import { NotFoundError } from '@/server/errors';
import { idParamsSchema } from '@/server/contracts/common';

/** Pfad-Parameter `[id]` → ID; ungültig ⇒ 404. */
export async function parseIdParam(params: Promise<{ id: string }>): Promise<number> {
  const parsed = idParamsSchema.safeParse(await params);
  if (!parsed.success) notFound();
  return parsed.data.id;
}

/** Service-Aufruf; „nicht sichtbar“ (NotFoundError) wird zur 404-Seite. Andere Fehler laufen weiter. */
export async function orNotFound<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
}
