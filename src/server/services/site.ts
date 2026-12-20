/**
 * `siteService` (AP-04): Standorte. Keine VRFs – ein Standort ist reine Stammdate, an der
 * Prefixe, VLANs und VPN-Tunnel hängen.
 *
 * Ablauf je Funktion (A §2.4): Grobprüfung des Rechts → Objekt mit `Visibility` laden (sonst 404)
 * → Recht am geladenen Objekt → Fachregeln → Schreiben + Audit in einer Transaktion.
 */
import 'server-only';
import { audit } from '../audit';
import { requirePermission } from '../authz/can';
import type { Actor } from '../authz/types';
import { visibilityFor } from '../authz/visibility';
import type { Id, Page } from '../contracts/common';
import type {
  CreateSiteInput,
  SiteDto,
  SiteListQuery,
  SiteRef,
  SiteService,
  UpdateSiteInput,
} from '../contracts/sites';
import { withTx } from '../db/tx';
import { ConflictError, NotFoundError } from '../errors';
import { decodeCursor, buildPage } from '../http/pagination';
import { readDb, findSite } from '../repo/base';
import type { SiteRow } from '../repo/rows';
import {
  insertSite,
  listAllSites,
  listSites,
  liveSiteCodeTaken,
  lockSite,
  setSiteDeleted,
  siteDependencies,
  updateSite,
} from '../repo/site-repo';
import { actorId, iso, isoOrNull, mapWriteErrors, siteCursorSchema } from './stammdaten-shared';

export function toSiteDto(row: SiteRow): SiteDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    street: row.street,
    zip: row.zip,
    city: row.city,
    country: row.country,
    description: row.description,
    deletedAt: isoOrNull(row.deletedAt),
    createdAt: iso(row.createdAt),
    createdBy: row.createdBy,
    updatedAt: iso(row.updatedAt),
    updatedBy: row.updatedBy,
  };
}

/** Felder, die ins Audit-Log wandern. */
const auditFields = (row: SiteRow) => ({
  code: row.code,
  name: row.name,
  street: row.street,
  zip: row.zip,
  city: row.city,
  country: row.country,
  description: row.description,
});

const label = (row: Pick<SiteRow, 'code' | 'name'>) => `${row.code} – ${row.name}`;

/** Lädt einen sichtbaren Standort; gelöschte nur auf Wunsch (und nur für Schreibberechtigte). */
async function loadSite(actor: Actor, id: Id, includeDeleted = false): Promise<SiteRow> {
  const row = await findSite(readDb(), visibilityFor(actor), id, { includeDeleted });
  if (!row) throw new NotFoundError('site');
  return row;
}

async function get(actor: Actor, id: Id): Promise<SiteDto> {
  requirePermission(actor, 'site.read');
  const row = await loadSite(actor, id, true);
  requirePermission(actor, 'site.read', { siteId: row.id });
  if (row.deletedAt) requirePermission(actor, 'site.write', { siteId: row.id });
  return toSiteDto(row);
}

async function list(actor: Actor, query: SiteListQuery): Promise<Page<SiteDto>> {
  requirePermission(actor, 'site.read');
  if (query.includeDeleted) requirePermission(actor, 'site.write');
  const rows = await listSites(readDb(), visibilityFor(actor), {
    q: query.q,
    includeDeleted: query.includeDeleted,
    limit: query.limit,
    after: decodeCursor(query.cursor, siteCursorSchema),
  });
  return buildPage(rows, query.limit, toSiteDto, (row) => ({ code: row.code, id: row.id }));
}

async function listAll(actor: Actor): Promise<SiteRef[]> {
  requirePermission(actor, 'site.read');
  const rows = await listAllSites(readDb(), visibilityFor(actor));
  return rows.map(({ id, code, name }) => ({ id, code, name }));
}

async function create(actor: Actor, input: CreateSiteInput): Promise<SiteDto> {
  // Standorte sind selbst „standortlos“: Anlegen nur mit globalem Scope.
  requirePermission(actor, 'site.write', { siteId: null });
  return withTx(async (tx) => {
    const id = await mapWriteErrors('code', () =>
      insertSite(
        tx,
        {
          code: input.code,
          name: input.name,
          street: input.street ?? null,
          zip: input.zip ?? null,
          city: input.city ?? null,
          country: input.country ?? null,
          description: input.description ?? null,
        },
        actorId(actor),
      ),
    );
    const row = await lockSite(tx, id);
    if (!row) throw new Error('Standort nach dem Anlegen nicht lesbar');
    await audit.record(tx, actor, {
      action: 'site.create',
      entityType: 'site',
      entityId: id,
      entityLabel: label(row),
      siteId: id,
      diff: audit.snapshot('created', auditFields(row)),
    });
    return toSiteDto(row);
  });
}

async function update(actor: Actor, id: Id, input: UpdateSiteInput): Promise<SiteDto> {
  requirePermission(actor, 'site.write');
  const visible = await loadSite(actor, id);
  requirePermission(actor, 'site.write', { siteId: visible.id });
  return withTx(async (tx) => {
    const before = await lockSite(tx, id);
    if (!before || before.deletedAt) throw new NotFoundError('site');

    const patch = {
      ...(input.code !== undefined && { code: input.code }),
      ...(input.name !== undefined && { name: input.name }),
      ...(input.street !== undefined && { street: input.street }),
      ...(input.zip !== undefined && { zip: input.zip }),
      ...(input.city !== undefined && { city: input.city }),
      ...(input.country !== undefined && { country: input.country }),
      ...(input.description !== undefined && { description: input.description }),
    };
    const diff = audit.diff(auditFields(before), patch);
    if (!diff) return toSiteDto(before);

    await mapWriteErrors('code', () => updateSite(tx, id, patch, actorId(actor)));
    const after = (await lockSite(tx, id))!;
    await audit.record(tx, actor, {
      action: 'site.update',
      entityType: 'site',
      entityId: id,
      entityLabel: label(after),
      siteId: id,
      diff,
    });
    return toSiteDto(after);
  });
}

async function remove(actor: Actor, id: Id): Promise<void> {
  requirePermission(actor, 'site.write');
  const visible = await loadSite(actor, id);
  requirePermission(actor, 'site.write', { siteId: visible.id });
  await withTx(async (tx) => {
    const row = await lockSite(tx, id);
    if (!row || row.deletedAt) throw new NotFoundError('site');

    const deps = await siteDependencies(tx, id);
    if (deps.prefixes || deps.vlans || deps.tunnels) {
      throw new ConflictError('conflict', {
        detail: 'Der Standort wird noch verwendet.',
        details: { entity: 'site', blockedBy: deps },
      });
    }
    await setSiteDeleted(tx, id, true, actorId(actor));
    await audit.record(tx, actor, {
      action: 'site.delete',
      entityType: 'site',
      entityId: id,
      entityLabel: label(row),
      siteId: id,
      diff: audit.snapshot('snapshot', auditFields(row)),
    });
  });
}

async function restore(actor: Actor, id: Id): Promise<SiteDto> {
  requirePermission(actor, 'site.write');
  const visible = await loadSite(actor, id, true);
  requirePermission(actor, 'site.write', { siteId: visible.id });
  return withTx(async (tx) => {
    const row = await lockSite(tx, id);
    if (!row) throw new NotFoundError('site');
    if (!row.deletedAt) {
      throw new ConflictError('conflict', { detail: 'Der Standort ist nicht gelöscht.' });
    }
    if (await liveSiteCodeTaken(tx, row.code, id)) {
      throw new ConflictError('duplicate', { details: { field: 'code' } });
    }
    await mapWriteErrors('code', () => setSiteDeleted(tx, id, false, actorId(actor)));
    const after = (await lockSite(tx, id))!;
    await audit.record(tx, actor, {
      action: 'site.restore',
      entityType: 'site',
      entityId: id,
      entityLabel: label(after),
      siteId: id,
      diff: audit.snapshot('snapshot', auditFields(after)),
    });
    return toSiteDto(after);
  });
}

export const siteService: SiteService = { list, listAll, get, create, update, remove, restore };
