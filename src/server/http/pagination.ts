/**
 * Keyset-Paginierung (Plan A §3.7): opaker Cursor = base64url(JSON) der Sortierschlüssel der
 * letzten Zeile. Repos lesen `limit + 1` Zeilen und rufen {@link buildPage}.
 */
import { type z } from 'zod';
import type { Page } from '../contracts/common';
import { ValidationError } from '../errors';

export function encodeCursor(value: Record<string, string | number | null>): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

/** @throws ValidationError (`invalid_cursor`) */
export function decodeCursor<T>(cursor: string | undefined, schema: z.ZodType<T>): T | null {
  if (!cursor) return null;
  try {
    return schema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    throw new ValidationError([
      { path: 'cursor', code: 'invalid_cursor', message: 'invalid_cursor' },
    ]);
  }
}

/** Aus `limit + 1` gelesenen Zeilen eine Seite bauen. */
export function buildPage<Row, Item>(
  rows: readonly Row[],
  limit: number,
  toItem: (row: Row) => Item,
  cursorOf: (row: Row) => Record<string, string | number | null>,
): Page<Item> {
  const pageRows = rows.slice(0, limit);
  const last = pageRows.at(-1);
  return {
    items: pageRows.map(toItem),
    nextCursor: rows.length > limit && last ? encodeCursor(cursorOf(last)) : null,
  };
}
