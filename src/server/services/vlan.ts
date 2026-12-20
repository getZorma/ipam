/**
 * `vlanService` (AP-04): VLANs je Standort. Netzadmin mit Standort-Scope pflegt die VLANs des
 * eigenen Standorts (Matrix Zeile 3), ändert aber keine Standorte (Zeile 2).
 */
import 'server-only';
import { audit } from '../audit';
import { requirePermission } from '../authz/can';
import type { Actor } from '../authz/types';
import { visibilityFor } from '../authz/visibility';
import type { Id, Page } from '../contracts/common';
import type {
  CreateVlanInput,
  UpdateVlanInput,
  VlanDto,
  VlanListQuery,
  VlanRef,
  VlanService,
} from '../contracts/sites';
import { withTx } from '../db/tx';
import { ConflictError, NotFoundError } from '../errors';
import { buildPage, decodeCursor } from '../http/pagination';
import { findSite, readDb } from '../repo/base';
import type { VlanRow } from '../repo/rows';
import {
  type VlanWithSite,
  findVlanWithSite,
  insertVlan,
  listVlans,
  listVlansForSite,
  liveVidTaken,
  lockVlan,
  setVlanDeleted,
  updateVlan,
  vlanNetworkCount,
} from '../repo/vlan-repo';
import { actorId, iso, isoOrNull, mapWriteErrors, vlanCursorSchema } from './stammdaten-shared';

export function toVlanDto({ vlan, site, networkCount }: VlanWithSite): VlanDto {
  return {
    id: vlan.id,
    site: { id: site.id, code: site.code, name: site.name },
    vid: vlan.vid,
    name: vlan.name,
    description: vlan.description,
    networkCount,
    deletedAt: isoOrNull(vlan.deletedAt),
    createdAt: iso(vlan.createdAt),
    createdBy: vlan.createdBy,
    updatedAt: iso(vlan.updatedAt),
    updatedBy: vlan.updatedBy,
  };
}

const auditFields = (row: VlanRow) => ({
  siteId: row.siteId,
  vid: row.vid,
  name: row.name,
  description: row.description,
});

const label = (row: Pick<VlanRow, 'vid' | 'name'>, siteCode: string) =>
  `${siteCode} · VLAN ${row.vid} ${row.name}`;

async function loadVlan(actor: Actor, id: Id, includeDeleted = false): Promise<VlanWithSite> {
  const found = await findVlanWithSite(readDb(), visibilityFor(actor), id, { includeDeleted });
  if (!found) throw new NotFoundError('vlan');
  return found;
}

async function list(actor: Actor, query: VlanListQuery): Promise<Page<VlanDto>> {
  requirePermission(actor, 'site.read');
  if (query.includeDeleted) requirePermission(actor, 'vlan.write');
  const rows = await listVlans(readDb(), visibilityFor(actor), {
    siteId: query.siteId,
    q: query.q,
    includeDeleted: query.includeDeleted,
    limit: query.limit,
    after: decodeCursor(query.cursor, vlanCursorSchema),
  });
  return buildPage(rows, query.limit, toVlanDto, (r) => ({
    siteCode: r.site.code,
    vid: r.vlan.vid,
    id: r.vlan.id,
  }));
}

async function listForSite(actor: Actor, siteId: Id): Promise<VlanRef[]> {
  requirePermission(actor, 'site.read');
  const visibility = visibilityFor(actor);
  const site = await findSite(readDb(), visibility, siteId);
  if (!site) throw new NotFoundError('site');
  requirePermission(actor, 'site.read', { siteId: site.id });
  const rows = await listVlansForSite(readDb(), visibility, siteId);
  return rows.map(({ id, vid, name }) => ({ id, vid, name }));
}

async function get(actor: Actor, id: Id): Promise<VlanDto> {
  requirePermission(actor, 'site.read');
  const found = await loadVlan(actor, id, true);
  requirePermission(actor, 'site.read', { siteId: found.vlan.siteId });
  if (found.vlan.deletedAt) requirePermission(actor, 'vlan.write', { siteId: found.vlan.siteId });
  return toVlanDto(found);
}

async function create(actor: Actor, input: CreateVlanInput): Promise<VlanDto> {
  requirePermission(actor, 'vlan.write');
  // Der Standort kommt aus dem Client: sichtbar und aktiv sein muss er trotzdem.
  const site = await findSite(readDb(), visibilityFor(actor), input.siteId);
  if (!site) throw new NotFoundError('site');
  requirePermission(actor, 'vlan.write', { siteId: site.id });

  return withTx(async (tx) => {
    const id = await mapWriteErrors('vid', () =>
      insertVlan(
        tx,
        {
          siteId: site.id,
          vid: input.vid,
          name: input.name,
          description: input.description ?? null,
        },
        actorId(actor),
      ),
    );
    const row = (await lockVlan(tx, id))!;
    await audit.record(tx, actor, {
      action: 'vlan.create',
      entityType: 'vlan',
      entityId: id,
      entityLabel: label(row, site.code),
      siteId: site.id,
      diff: audit.snapshot('created', auditFields(row)),
    });
    return toVlanDto({
      vlan: row,
      site: { id: site.id, code: site.code, name: site.name },
      networkCount: 0,
    });
  });
}

async function update(actor: Actor, id: Id, input: UpdateVlanInput): Promise<VlanDto> {
  requirePermission(actor, 'vlan.write');
  const found = await loadVlan(actor, id);
  requirePermission(actor, 'vlan.write', { siteId: found.vlan.siteId });

  await withTx(async (tx) => {
    const before = await lockVlan(tx, id);
    if (!before || before.deletedAt) throw new NotFoundError('vlan');
    const patch = {
      ...(input.vid !== undefined && { vid: input.vid }),
      ...(input.name !== undefined && { name: input.name }),
      ...(input.description !== undefined && { description: input.description }),
    };
    const diff = audit.diff(auditFields(before), patch);
    if (!diff) return;
    await mapWriteErrors('vid', () => updateVlan(tx, id, patch, actorId(actor)));
    const after = (await lockVlan(tx, id))!;
    await audit.record(tx, actor, {
      action: 'vlan.update',
      entityType: 'vlan',
      entityId: id,
      entityLabel: label(after, found.site.code),
      siteId: after.siteId,
      diff,
    });
  });
  return toVlanDto(await loadVlan(actor, id));
}

async function remove(actor: Actor, id: Id): Promise<void> {
  requirePermission(actor, 'vlan.write');
  const found = await loadVlan(actor, id);
  requirePermission(actor, 'vlan.write', { siteId: found.vlan.siteId });
  await withTx(async (tx) => {
    const row = await lockVlan(tx, id);
    if (!row || row.deletedAt) throw new NotFoundError('vlan');
    const networks = await vlanNetworkCount(tx, id);
    if (networks > 0) {
      throw new ConflictError('conflict', {
        detail: 'Das VLAN wird noch von Netzen verwendet.',
        details: { entity: 'vlan', blockedBy: { networks } },
      });
    }
    await setVlanDeleted(tx, id, true, actorId(actor));
    await audit.record(tx, actor, {
      action: 'vlan.delete',
      entityType: 'vlan',
      entityId: id,
      entityLabel: label(row, found.site.code),
      siteId: row.siteId,
      diff: audit.snapshot('snapshot', auditFields(row)),
    });
  });
}

async function restore(actor: Actor, id: Id): Promise<VlanDto> {
  requirePermission(actor, 'vlan.write');
  const found = await loadVlan(actor, id, true);
  requirePermission(actor, 'vlan.write', { siteId: found.vlan.siteId });
  await withTx(async (tx) => {
    const row = await lockVlan(tx, id);
    if (!row) throw new NotFoundError('vlan');
    if (!row.deletedAt) {
      throw new ConflictError('conflict', { detail: 'Das VLAN ist nicht gelöscht.' });
    }
    // Der Standort muss aktiv sein, sonst hinge das VLAN an einem gelöschten Standort.
    const site = await findSite(tx, visibilityFor(actor), row.siteId);
    if (!site) {
      throw new ConflictError('conflict', {
        detail: 'Der Standort des VLANs ist gelöscht.',
        details: { entity: 'vlan', blockedBy: { site: 1 } },
      });
    }
    if (await liveVidTaken(tx, row.siteId, row.vid, id)) {
      throw new ConflictError('duplicate', { details: { field: 'vid' } });
    }
    await mapWriteErrors('vid', () => setVlanDeleted(tx, id, false, actorId(actor)));
    await audit.record(tx, actor, {
      action: 'vlan.restore',
      entityType: 'vlan',
      entityId: id,
      entityLabel: label(row, found.site.code),
      siteId: row.siteId,
      diff: audit.snapshot('snapshot', auditFields(row)),
    });
  });
  return toVlanDto(await loadVlan(actor, id));
}

export const vlanService: VlanService = {
  list,
  listForSite,
  get,
  create,
  update,
  remove,
  restore,
};
