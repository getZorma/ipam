/**
 * Zugriff auf `audit_log` (Besitzer AP-03). Schreiben nur per INSERT (der App-DB-Benutzer hat
 * auf dieser Tabelle nur `SELECT, INSERT`; Trigger lehnen UPDATE/DELETE ab).
 *
 * Lesende Abfragen verlangen eine `Visibility` und setzen daraus den Audit-Sichtfilter
 * ({@link auditVisibility}). Sortierung immer `ts DESC, id DESC` (Keyset); die Filter treffen
 * die Indizes `(entity_type, entity_id, ts)`, `(customer_id, ts)`, `(actor_user_id, ts)`,
 * `(action, ts)` und `(ts)` – InnoDB hängt `id` an jeden Sekundärindex an.
 */
import 'server-only';
import { type SQL, and, desc, eq, gte, inArray, isNull, like, lt, lte, or, sql } from 'drizzle-orm';
import type { Visibility } from '../authz/visibility';
import type { DbOrTx } from '../db/client';
import { auditLog, users, vlans } from '../db/schema';
import type { AuditLogRow, NewAuditLogRow, VlanRow } from './rows';
import { vlanVisibility } from './visibility-filters';

export async function insertAuditRow(db: DbOrTx, row: NewAuditLogRow): Promise<void> {
  await db.insert(auditLog).values(row);
}

/**
 * Objekttypen, deren Einträge Kunden überhaupt sehen können (Fußnote 6: nur eigene Objekte).
 * Sessions, Tokens, Login-Anbieter, System … bleiben Kunden immer verborgen.
 */
export const CUSTOMER_AUDIT_ENTITY_TYPES = [
  'customer',
  'prefix',
  'network',
  'address',
  'user',
] as const;

/**
 * Audit-Sichtfilter:
 * - alles: keine Einschränkung;
 * - Standort-Scope: Einträge der eigenen Standorte sowie standortlose Einträge;
 * - Kunde: nur Einträge, deren Mandant zum Zeitpunkt ein eigener war, oder Einträge zum
 *   eigenen Kundenobjekt – und nur zu {@link CUSTOMER_AUDIT_ENTITY_TYPES}.
 */
export function auditVisibility(visibility: Visibility): SQL | undefined {
  switch (visibility.kind) {
    case 'all':
      return undefined;
    case 'none':
      return sql`FALSE`;
    case 'sites':
      return or(inArray(auditLog.siteId, [...visibility.siteIds]), isNull(auditLog.siteId));
    case 'customers': {
      const ids = [...visibility.customerIds];
      return and(
        inArray(auditLog.entityType, [...CUSTOMER_AUDIT_ENTITY_TYPES]),
        or(
          inArray(auditLog.customerId, ids),
          and(eq(auditLog.entityType, 'customer'), inArray(auditLog.entityId, ids)),
        ),
      );
    }
  }
}

export interface AuditCursor {
  ts: Date;
  id: number;
}

export interface AuditRowFilter {
  /** Objektbezug: `entity_type IN (…) AND entity_id = …` (Verlauf). */
  entity?: { types: readonly string[]; id: number };
  /** Nur diese Objekttypen. */
  entityTypes?: readonly string[];
  entityId?: number;
  actorUserId?: number;
  /** Exakte Aktion oder Präfix (`auth.` für `auth.*`). */
  action?: { exact: string } | { prefix: string };
  customerId?: number;
  siteId?: number;
  from?: Date;
  to?: Date;
  /** Teiltext in Objekt-Bezeichnung oder Akteur. */
  q?: string;
}

/** Zeile samt Benutzertyp des Akteurs (für „Betreiber“ in der Kundensicht). */
export interface AuditListRow extends AuditLogRow {
  actorUserType: 'staff' | 'customer' | null;
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (ch) => `\\${ch}`);

function filterConditions(filter: AuditRowFilter): (SQL | undefined)[] {
  const conditions: (SQL | undefined)[] = [];
  if (filter.entity) {
    conditions.push(
      filter.entity.types.length === 1
        ? eq(auditLog.entityType, filter.entity.types[0]!)
        : inArray(auditLog.entityType, [...filter.entity.types]),
      eq(auditLog.entityId, filter.entity.id),
    );
  }
  if (filter.entityTypes) {
    conditions.push(
      filter.entityTypes.length
        ? inArray(auditLog.entityType, [...filter.entityTypes])
        : sql`FALSE`,
    );
  }
  if (filter.entityId !== undefined) conditions.push(eq(auditLog.entityId, filter.entityId));
  if (filter.actorUserId !== undefined) {
    conditions.push(eq(auditLog.actorUserId, filter.actorUserId));
  }
  if (filter.action) {
    conditions.push(
      'exact' in filter.action
        ? eq(auditLog.action, filter.action.exact)
        : like(auditLog.action, `${escapeLike(filter.action.prefix)}%`),
    );
  }
  if (filter.customerId !== undefined) conditions.push(eq(auditLog.customerId, filter.customerId));
  if (filter.siteId !== undefined) conditions.push(eq(auditLog.siteId, filter.siteId));
  if (filter.from) conditions.push(gte(auditLog.ts, filter.from));
  if (filter.to) conditions.push(lte(auditLog.ts, filter.to));
  if (filter.q) {
    const pattern = `%${escapeLike(filter.q)}%`;
    conditions.push(or(like(auditLog.entityLabel, pattern), like(auditLog.actorLabel, pattern)));
  }
  return conditions;
}

/**
 * Einträge absteigend nach Zeit. Liest `limit + 1` Zeilen (für `buildPage`).
 * @param after Keyset-Cursor: Einträge strikt älter als dieser.
 */
export async function listAuditRows(
  db: DbOrTx,
  visibility: Visibility,
  filter: AuditRowFilter,
  page: { after: AuditCursor | null; limit: number },
): Promise<AuditListRow[]> {
  const conditions = [auditVisibility(visibility), ...filterConditions(filter)];
  if (page.after) {
    conditions.push(
      or(
        lt(auditLog.ts, page.after.ts),
        and(eq(auditLog.ts, page.after.ts), lt(auditLog.id, page.after.id)),
      ),
    );
  }
  const rows = await db
    .select({ entry: auditLog, actorUserType: users.type })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorUserId))
    .where(and(...conditions))
    .orderBy(desc(auditLog.ts), desc(auditLog.id))
    .limit(page.limit + 1);
  return rows.map((row) => ({ ...row.entry, actorUserType: row.actorUserType }));
}

/** VLAN für die Verlaufsansicht (auch gelöscht), gefiltert nach Sichtbarkeit. */
export async function findVlanForHistory(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
): Promise<VlanRow | null> {
  const [row] = await db
    .select()
    .from(vlans)
    .where(and(eq(vlans.id, id), vlanVisibility(visibility)))
    .limit(1);
  return row ?? null;
}

/**
 * Benutzer für die Verlaufsansicht (auch gelöscht): Betreiber sehen alle Benutzer,
 * Kundenakteure nur Benutzer ihrer Mandanten. Die Rechte prüft der Service.
 */
export async function findUserForHistory(
  db: DbOrTx,
  visibility: Visibility,
  id: number,
): Promise<{ id: number; type: 'staff' | 'customer'; customerId: number | null } | null> {
  const scope =
    visibility.kind === 'customers'
      ? inArray(users.customerId, [...visibility.customerIds])
      : visibility.kind === 'none'
        ? sql`FALSE`
        : undefined;
  const [row] = await db
    .select({ id: users.id, type: users.type, customerId: users.customerId })
    .from(users)
    .where(and(eq(users.id, id), scope))
    .limit(1);
  return row ?? null;
}
