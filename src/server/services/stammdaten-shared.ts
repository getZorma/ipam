/** Gemeinsame Helfer der Stammdaten- und Benutzer-Services (AP-04/AP-06). */
import 'server-only';
import { z } from 'zod';
import type { Actor } from '../authz/types';
import { isDuplicateEntry, mapDbError } from '../db/errors';
import { ConflictError } from '../errors';

export const iso = (date: Date): string => date.toISOString();
export const isoOrNull = (date: Date | null): string | null => (date ? date.toISOString() : null);

/** Akteur-ID für `created_by`/`updated_by` (Systemakteur ⇒ `null`). */
export const actorId = (actor: Actor): number | null =>
  actor.authMethod === 'system' ? null : actor.userId;

/**
 * Bildet Eindeutigkeitsverletzungen auf `duplicate` (mit Feldname) und bekannte DB-Fehler auf
 * Fehlerklassen ab; alles andere wird unverändert weitergereicht.
 */
export async function mapWriteErrors<T>(field: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isDuplicateEntry(error)) {
      throw new ConflictError('duplicate', { details: { field }, cause: error });
    }
    throw mapDbError(error) ?? error;
  }
}

/** Keyset-Cursor-Schemata. */
export const siteCursorSchema = z.object({ code: z.string(), id: z.number().int() });
export const vlanCursorSchema = z.object({
  siteCode: z.string(),
  vid: z.number().int(),
  id: z.number().int(),
});
export const nameCursorSchema = z.object({ name: z.string(), id: z.number().int() });
export const userCursorSchema = z.object({ email: z.string(), id: z.number().int() });
