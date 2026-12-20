/**
 * `auditService` (AP-03): Audit-Log durchsuchen, Objektverläufe, letzte Änderungen.
 *
 * Sichtregeln (Plan A §2.2 Zeilen 22/23, Fußnote 6):
 * - `search` nur mit `audit.read` (Betreiber); Standort-Scope sieht Einträge der eigenen
 *   Standorte sowie standortlose Einträge.
 * - `history` verlangt ein für den Akteur sichtbares Objekt (sonst 404) und `history.read` am
 *   geladenen Objekt (sonst 403). Netz-Verläufe umfassen `prefix`- und `network`-Einträge.
 * - Kunden sehen nur Einträge zu eigenen Objekten (Mandant zum Zeitpunkt), interne Akteure als
 *   „Betreiber“ und Differenzen ohne interne Felder.
 */
import 'server-only';
import { z } from 'zod';
import { filterDiffForCustomer } from '../audit/diff';
import { can, requirePermission } from '../authz/can';
import type { Actor, ResourceRef } from '../authz/types';
import { visibilityFor } from '../authz/visibility';
import {
  type AuditAction,
  type AuditCustomerDto,
  type AuditDtoFor,
  type AuditEntityType,
  type AuditQuery,
  type AuditService,
  type AuditStaffDto,
  HISTORY_ENTITY_TYPES,
  type HistoryEntityType,
} from '../contracts/audit';
import { type Id, PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX, type Page } from '../contracts/common';
import { ForbiddenError, NotFoundError, ValidationError } from '../errors';
import { buildPage, decodeCursor } from '../http/pagination';
import {
  type AuditCursor,
  type AuditListRow,
  type AuditRowFilter,
  findUserForHistory,
  findVlanForHistory,
  listAuditRows,
} from '../repo/audit-repo';
import { findAddress, findCustomer, findPrefix, findSite, readDb } from '../repo/base';

/** Anzeigename interner Akteure in der Kundensicht. */
export const OPERATOR_LABEL = 'operator';

/** Objekttypen der Dashboard-Liste für Betreiber ohne `audit.read` (Operator). */
const IPAM_ENTITY_TYPES: readonly AuditEntityType[] = [
  'site',
  'vlan',
  'customer',
  'prefix',
  'network',
  'address',
];

const RECENT_LIMIT_MAX = 100;

// --- DTOs ---------------------------------------------------------------------------------

function isOperatorRow(row: AuditListRow): boolean {
  // Kundenbenutzer (auch per API-Token) erscheinen mit Namen; alle anderen – Betreiber,
  // Systemjobs, unbekannte oder gelöschte Konten – als „Betreiber“.
  return row.actorUserType !== 'customer';
}

export function toStaffDto(row: AuditListRow): AuditStaffDto {
  return {
    id: row.id,
    ts: row.ts.toISOString(),
    actorLabel: row.actorLabel,
    actorIsOperator: isOperatorRow(row),
    action: row.action as AuditAction,
    entityType: row.entityType as AuditEntityType,
    entityId: row.entityId,
    entityLabel: row.entityLabel,
    diff: row.diff ?? null,
    actorUserId: row.actorUserId,
    actorType: row.actorType,
    authMethod: row.authMethod,
    ip: row.ip,
    requestId: row.requestId,
    customerId: row.customerId,
    siteId: row.siteId,
    reason: row.reason,
  };
}

export function toCustomerDto(row: AuditListRow): AuditCustomerDto {
  const operator = isOperatorRow(row);
  return {
    id: row.id,
    ts: row.ts.toISOString(),
    actorLabel: operator ? OPERATOR_LABEL : row.actorLabel,
    actorIsOperator: operator,
    action: row.action as AuditAction,
    entityType: row.entityType as AuditEntityType,
    entityId: row.entityId,
    entityLabel: row.entityLabel,
    diff: filterDiffForCustomer(row.diff, row.entityType),
  };
}

function toDto<A extends Actor>(actor: A, row: AuditListRow): AuditDtoFor<A> {
  return (actor.type === 'staff' ? toStaffDto(row) : toCustomerDto(row)) as AuditDtoFor<A>;
}

// --- Paginierung --------------------------------------------------------------------------

const cursorSchema = z.object({ ts: z.iso.datetime(), id: z.number().int().positive() });

function decodeAuditCursor(cursor: string | undefined): AuditCursor | null {
  const decoded = decodeCursor(cursor, cursorSchema);
  return decoded ? { ts: new Date(decoded.ts), id: decoded.id } : null;
}

const cursorOf = (row: AuditListRow) => ({ ts: row.ts.toISOString(), id: row.id });

const clampLimit = (limit: number | undefined, max = PAGE_LIMIT_MAX) =>
  Math.min(Math.max(Math.trunc(limit ?? PAGE_LIMIT_DEFAULT), 1), max);

/** Neuere zuerst; bei gleicher Zeit höhere ID zuerst. */
const byNewest = (a: AuditListRow, b: AuditListRow) =>
  b.ts.getTime() - a.ts.getTime() || b.id - a.id;

// --- Filter -------------------------------------------------------------------------------

const ACTION_PATTERN = /^[a-z0-9_.]+\*?$/;

function actionFilter(action: string | undefined): AuditRowFilter['action'] {
  if (!action) return undefined;
  if (!ACTION_PATTERN.test(action)) {
    throw new ValidationError([
      { path: 'action', code: 'invalid_action', message: 'invalid_action' },
    ]);
  }
  return action.endsWith('*') ? { prefix: action.slice(0, -1) } : { exact: action };
}

// --- Objektauflösung für den Verlauf ------------------------------------------------------

interface HistoryTarget {
  /** Objekttypen der Einträge (Netz: `prefix` und `network`). */
  types: readonly AuditEntityType[];
  resource: ResourceRef;
  /** Kundenverlauf: zusätzlich alle Einträge mit diesem Mandanten. */
  customerId?: Id;
}

async function resolveHistoryTarget(
  actor: Actor,
  entityType: HistoryEntityType,
  entityId: Id,
): Promise<HistoryTarget> {
  const db = readDb();
  const visibility = visibilityFor(actor);
  switch (entityType) {
    case 'prefix':
    case 'network': {
      const prefix = await findPrefix(db, visibility, entityId, { includeDeleted: true });
      if (!prefix) throw new NotFoundError(entityType);
      if (entityType === 'network' && prefix.kind !== 'network') throw new NotFoundError('network');
      return {
        types: prefix.kind === 'network' ? ['prefix', 'network'] : ['prefix'],
        resource: { siteId: prefix.siteId, customerId: prefix.effectiveCustomerId },
      };
    }
    case 'address': {
      const found = await findAddress(db, visibility, entityId);
      if (!found) throw new NotFoundError('address');
      return {
        types: ['address'],
        resource: {
          siteId: found.network.siteId,
          customerId: found.address.customerId ?? found.network.effectiveCustomerId,
        },
      };
    }
    case 'customer': {
      const customer = await findCustomer(db, visibility, entityId, { includeDeleted: true });
      if (!customer) throw new NotFoundError('customer');
      return {
        types: ['customer'],
        resource: { siteId: null, customerId: customer.id },
        customerId: customer.id,
      };
    }
    case 'site': {
      const site = await findSite(db, visibility, entityId, { includeDeleted: true });
      if (!site) throw new NotFoundError('site');
      return { types: ['site'], resource: { siteId: site.id } };
    }
    case 'vlan': {
      const vlan = await findVlanForHistory(db, visibility, entityId);
      if (!vlan) throw new NotFoundError('vlan');
      return { types: ['vlan'], resource: { siteId: vlan.siteId } };
    }
    case 'user': {
      const user = await findUserForHistory(db, visibility, entityId);
      if (!user) throw new NotFoundError('user');
      // Verlauf eines Benutzers nur für Benutzerverwalter (Zeilen 20/21).
      const manages =
        can(actor, 'user.manage') ||
        (user.type === 'customer' &&
          can(actor, 'customer_user.manage', { customerId: user.customerId }));
      if (!manages) throw new ForbiddenError({ details: { permission: 'user.manage' } });
      return {
        types: ['user'],
        resource:
          user.type === 'customer'
            ? { siteId: null, customerId: user.customerId }
            : { siteId: null },
      };
    }
  }
}

// --- Service ------------------------------------------------------------------------------

async function search(actor: Actor, query: AuditQuery): Promise<Page<AuditStaffDto>> {
  requirePermission(actor, 'audit.read');
  if (actor.type !== 'staff') throw new ForbiddenError({ details: { permission: 'audit.read' } });

  const limit = clampLimit(query.limit);
  const filter: AuditRowFilter = {
    entityTypes: query.entityType ? [query.entityType] : undefined,
    entityId: query.entityId,
    actorUserId: query.actorUserId,
    action: actionFilter(query.action),
    customerId: query.customerId,
    siteId: query.siteId,
    from: query.from ? new Date(query.from) : undefined,
    to: query.to ? new Date(query.to) : undefined,
    q: query.q || undefined,
  };
  const rows = await listAuditRows(readDb(), visibilityFor(actor), filter, {
    after: decodeAuditCursor(query.cursor),
    limit,
  });
  return buildPage(rows, limit, toStaffDto, cursorOf);
}

async function history<A extends Actor>(
  actor: A,
  entityType: HistoryEntityType,
  entityId: Id,
  query: { cursor?: string; limit: number },
): Promise<Page<AuditDtoFor<A>>> {
  if (!(HISTORY_ENTITY_TYPES as readonly string[]).includes(entityType)) {
    throw new NotFoundError(entityType);
  }
  // Grobprüfung vor dem Laden: ohne das Recht in irgendeinem Scope gibt es keinen Verlauf.
  requirePermission(actor, 'history.read');
  const target = await resolveHistoryTarget(actor, entityType, entityId);
  requirePermission(actor, 'history.read', target.resource);

  const limit = clampLimit(query.limit);
  const after = decodeAuditCursor(query.cursor);
  const db = readDb();
  const visibility = visibilityFor(actor);

  let rows = await listAuditRows(
    db,
    visibility,
    { entity: { types: target.types, id: entityId } },
    { after, limit },
  );
  if (target.customerId !== undefined) {
    // Kundenverlauf = Einträge zum Kundenobjekt + alle Einträge mit diesem Mandanten.
    // Zwei Index-Abfragen statt OR, zusammengeführt nach (ts, id).
    const related = await listAuditRows(
      db,
      visibility,
      { customerId: target.customerId },
      { after, limit },
    );
    const merged = new Map<number, AuditListRow>();
    for (const row of [...rows, ...related]) merged.set(row.id, row);
    rows = [...merged.values()].sort(byNewest).slice(0, limit + 1);
  }
  return buildPage(rows, limit, (row) => toDto(actor, row), cursorOf);
}

async function recent<A extends Actor>(actor: A, limit: number): Promise<AuditDtoFor<A>[]> {
  requirePermission(actor, 'history.read');
  const filter: AuditRowFilter =
    actor.type === 'staff' && !can(actor, 'audit.read') ? { entityTypes: IPAM_ENTITY_TYPES } : {};
  const take = clampLimit(limit, RECENT_LIMIT_MAX);
  const rows = await listAuditRows(readDb(), visibilityFor(actor), filter, {
    after: null,
    limit: take,
  });
  return rows.slice(0, take).map((row) => toDto(actor, row));
}

export const auditService: AuditService = { search, history, recent };
