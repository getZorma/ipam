/**
 * Prefix-Service (AP-07): Hierarchie aus Containern und Netzen für IPv4 und IPv6
 * (A §1.3, §1.4, §3.1, §3.3).
 *
 * Jede Funktion: `(actor, …)` → Objekt mit `Visibility` laden (nicht sichtbar ⇒ 404) → Recht am
 * geladenen Objekt prüfen (⇒ 403) → Fachregeln → Schreiben und Audit in einer Transaktion.
 *
 * Strukturänderungen (anlegen, umhängen, löschen, wiederherstellen, aufteilen, zuteilen) sperren
 * als erste Anweisung den Adressraum der Familie; erst danach wird gelesen. Reihenfolge der
 * Sperren: Adressraum → Prefixzeile → Adresse.
 *
 * Netze (kind = 'network') legt ausschließlich `networkService.createNetwork()` an und ändert
 * ausschließlich `editNetwork()`. Dieser Service fasst Gateway-Zeilen nur an, wenn ein Netz
 * gelöscht wird (Zeilen entfallen, Snapshot im Audit) oder aufgeteilt wird (Zeilen wandern
 * unverändert in das Kindnetz, das sie enthält).
 */
import 'server-only';
import { z } from 'zod';
import {
  type IpPrefix,
  bitLength,
  candidateAncestors,
  containingPrefixes,
  findFreeBlocks,
  formatAddress,
  formatPrefix,
  isReservedHostAddress,
  nextFreePrefixes,
  parseAddress,
  parsePrefix,
  rangeSize,
  splitPrefix,
} from '@/lib/ip';
import { audit } from '../../audit';
import { requirePermission } from '../../authz/can';
import type { Actor } from '../../authz/types';
import { type Visibility, systemVisibility, visibilityFor } from '../../authz/visibility';
import type { Page } from '../../contracts/common';
import type { NetworkStaffDto } from '../../contracts/networks';
import {
  type AllocateNetworkInput,
  type CreateContainerInput,
  type DeletePrefixInput,
  type FreeBlockDto,
  type NextFreeQuery,
  type PrefixDtoFor,
  type PrefixListQuery,
  type PrefixService,
  type PrefixStaffDto,
  type RestoreResultDto,
  SPLIT_MAX_CHILDREN,
  type SplitPrefixInput,
  type SplitResultDto,
  type UpdateContainerInput,
  type UsageDto,
  createContainerInputSchema,
  deletePrefixInputSchema,
  nextFreeQuerySchema,
  prefixListQuerySchema,
  splitPrefixInputSchema,
  updateContainerInputSchema,
} from '../../contracts/prefixes';
import { bufferToIp, ipToBuffer } from '../../db/binary';
import { withNetworkEditContext } from '../../db/network-edit-context';
import { type DbOrTx, type Tx, lockAddressSpace } from '../../db/tx';
import { ConflictError, NotFoundError, VersionConflictError } from '../../errors';
import { buildPage, decodeCursor } from '../../http/pagination';
import { findAddressesByValue, findPrefix, findSite, lockPrefix, readDb } from '../../repo/base';
import {
  type PrefixCursor,
  type PrefixFieldUpdate,
  type PrefixListFilter,
  type PrefixRecord,
  cascadeSite,
  childRanges,
  childRows,
  clearStaleVlan,
  countAddresses,
  countNonGatewayAddresses,
  deleteGatewayRows,
  descendantSiteIds,
  descendantVlanMismatches,
  dhcpRangesOf,
  findDeleteSnapshot,
  findPrefixRecord,
  findRecordsByPoints,
  insertPrefix,
  insertPrefixes,
  listChildRecords,
  listPrefixRecords,
  loadNetworkSnapshot,
  lockPrefixAnyState,
  moveAddressesToChildren,
  moveSettingsToChildren,
  replaceDhcpRangesForSplit,
  setParent,
  softDeletePrefix,
  undeletePrefix,
  updatePrefixFields,
} from '../../repo/prefix-repo';
import type { NewPrefixRow, PrefixRow } from '../../repo/rows';
import { createNetworkInTx, prepareCreateNetwork } from '../network/create';
import { computeUsage, loadExtras, toPrefixDto, toStaffDto } from './dto';
import { adoptDescendants, planPlacement, recordReparents, reparentSummary } from './hierarchy';
import { allocateNetworkInputSchema } from './schemas';
import {
  invalid,
  parseInput,
  prefixRef,
  requireRead,
  rowPrefix,
  runTx,
  toBlock,
  toPoints,
  toRange,
} from './shared';

// --- Hilfen -----------------------------------------------------------------------------

const cursorSchema = z.object({
  f: z.number().int(),
  s: z.string().regex(/^[0-9a-f]{32}$/),
  l: z.number().int(),
  i: z.number().int(),
});

const cursorOf = (record: PrefixRecord): PrefixCursor => ({
  f: record.row.family,
  s: record.row.start.toString('hex'),
  l: record.row.prefixLen,
  i: record.row.id,
});

const notFound = () => new NotFoundError('prefix');

/** Lädt einen sichtbaren Prefix (sonst 404) und prüft das Leserecht (sonst 403). */
async function loadForRead(
  actor: Actor,
  id: number,
  permission: 'prefix.read' | 'prefix.next_free',
): Promise<{ visibility: Visibility; record: PrefixRecord }> {
  const visibility = visibilityFor(actor);
  const record = await findPrefixRecord(readDb(), visibility, id);
  if (!record) throw notFound();
  requireRead(actor, visibility, permission, record.row);
  return { visibility, record };
}

/** Lädt einen sichtbaren Prefix (sonst 404) und prüft ein Schreibrecht am Objekt (sonst 403). */
async function loadForWrite(
  actor: Actor,
  id: number,
  permission: 'prefix.write' | 'prefix.allocate',
  options: { includeDeleted?: boolean } = {},
): Promise<{ visibility: Visibility; record: PrefixRecord }> {
  const visibility = visibilityFor(actor);
  const record = await findPrefixRecord(readDb(), visibility, id, options);
  if (!record) throw notFound();
  requirePermission(actor, permission, prefixRef(record.row));
  return { visibility, record };
}

/** Zeile unter Sperre erneut lesen und die erwartete Version vergleichen. */
async function lockVersioned(tx: Tx, id: number, version: number): Promise<PrefixRow> {
  const row = await lockPrefix(tx, id);
  if (!row) throw notFound();
  if (row.version !== version) throw new VersionConflictError();
  return row;
}

/** Ergebnis eines Schreibzugriffs – innerhalb der Transaktion gelesen. */
async function staffResult(tx: Tx, id: number): Promise<PrefixStaffDto> {
  const record = await findPrefixRecord(tx, systemVisibility('Ergebnis des Schreibzugriffs'), id, {
    includeDeleted: true,
  });
  if (!record) throw notFound();
  return toStaffDto(record);
}

function listFilter(query: PrefixListQuery): PrefixListFilter {
  const filter: PrefixListFilter = {
    family: query.family,
    siteId: query.siteId,
    parentId: query.parentId,
    kind: query.kind,
    role: query.role,
    status: query.status,
    customerId: query.customerId,
    q: query.q || undefined,
  };
  if (query.contains) {
    const address = parseAddress(query.contains);
    filter.containing = { family: address.family, points: toPoints(containingPrefixes(address)) };
  }
  if (query.within) filter.within = toBlock(parsePrefix(query.within));
  return filter;
}

async function listPage<A extends Actor>(
  actor: A,
  query: PrefixListQuery,
  deleted: boolean,
): Promise<Page<PrefixDtoFor<A>>> {
  const visibility = visibilityFor(actor);
  const db = readDb();
  const rows = await listPrefixRecords(
    db,
    visibility,
    { ...listFilter(query), deleted },
    { limit: query.limit + 1, cursor: decodeCursor(query.cursor, cursorSchema) },
  );
  const pageRows = rows.slice(0, query.limit);
  const extras = await loadExtras(db, actor, visibility, pageRows, {
    withUsage: query.withUsage && !deleted,
  });
  return buildPage(
    rows,
    query.limit,
    (record) => toPrefixDto(actor, visibility, record, extras.get(record.row.id)),
    (record) => ({ ...cursorOf(record) }),
  );
}

const toFreeBlockDto = (block: IpPrefix): FreeBlockDto => ({
  cidr: formatPrefix(block),
  prefixLen: block.prefixLen,
  size: rangeSize(block).toString(),
});

/** Bereiche aller direkten Kinder – Belegung zählt unabhängig von der Sichtbarkeit. */
async function occupiedRanges(db: DbOrTx, container: PrefixRow) {
  return (await childRanges(db, container.id)).map((child) => toRange(container.family, child));
}

function requireContainer(row: PrefixRow): void {
  if (row.kind !== 'container') {
    throw new ConflictError('prefix_must_be_container', {
      detail: `${row.cidr} ist ein Netz – freie Blöcke gibt es nur in Containern.`,
      details: { cidr: row.cidr },
    });
  }
}

function requireChildLength(container: PrefixRow, prefixLen: number): void {
  if (prefixLen <= container.prefixLen || prefixLen > bitLength(container.family)) {
    throw invalid(
      'prefixLen',
      'prefix_len_out_of_range',
      `Präfixlänge muss zwischen /${container.prefixLen + 1} und /${bitLength(container.family)} liegen.`,
    );
  }
}

/** Felder eines Prefix für Audit-Snapshots (nur JSON-Werte, keine Binärspalten). */
function auditFields(row: Pick<NewPrefixRow, 'cidr' | 'kind'> & Partial<NewPrefixRow>) {
  return {
    cidr: row.cidr,
    kind: row.kind,
    role: row.role ?? 'standard',
    status: row.status ?? 'active',
    name: row.name ?? null,
    description: row.description ?? null,
    siteId: row.siteId ?? null,
    parentId: row.parentId ?? null,
    customerId: row.customerId ?? null,
    effectiveCustomerId: row.effectiveCustomerId ?? null,
    internalNote: row.internalNote ?? null,
  };
}

async function requireKnownSite(tx: Tx, actor: Actor, siteId: number): Promise<void> {
  if (!(await findSite(tx, visibilityFor(actor), siteId))) {
    throw invalid('siteId', 'unknown_site', 'Standort nicht gefunden.');
  }
}

// --- Aufteilen --------------------------------------------------------------------------

function splitPieces(prefix: IpPrefix, prefixLen: number): IpPrefix[] {
  if (prefixLen <= prefix.prefixLen || prefixLen > bitLength(prefix.family)) {
    throw invalid(
      'prefixLen',
      'prefix_len_out_of_range',
      `Präfixlänge muss zwischen /${prefix.prefixLen + 1} und /${bitLength(prefix.family)} liegen.`,
    );
  }
  if (prefixLen - prefix.prefixLen > Math.log2(SPLIT_MAX_CHILDREN)) {
    throw invalid(
      'prefixLen',
      'split_too_many_children',
      `Höchstens ${SPLIT_MAX_CHILDREN} Kinder je Aufteilung.`,
    );
  }
  return splitPrefix(prefix, prefixLen, SPLIT_MAX_CHILDREN);
}

/**
 * Adressen, die zur Netz-/Broadcastadresse eines Kindnetzes würden (A §3.3). Geprüft werden
 * nur die Randadressen der Kinder – höchstens zwei Punktabfragen je Kind.
 */
async function splitConflicts(
  tx: Tx,
  network: PrefixRow,
  pieces: readonly IpPrefix[],
): Promise<SplitResultDto['conflicts']> {
  const edges = new Map<string, { piece: IpPrefix; reason: 'network' | 'broadcast' }>();
  for (const piece of pieces) {
    for (const [value, reason] of [
      [piece.start, 'network'],
      [piece.end, 'broadcast'],
    ] as const) {
      if (isReservedHostAddress(piece, { family: piece.family, value })) {
        edges.set(value.toString(), { piece, reason });
      }
    }
  }
  if (edges.size === 0) return [];
  const rows = await findAddressesByValue(
    tx,
    network.id,
    [...edges.keys()].map((value) => ipToBuffer(network.family, BigInt(value))),
  );
  return rows
    .map((row) => {
      const edge = edges.get(bufferToIp(row.family, row.address).toString())!;
      return { address: row.addressText, child: formatPrefix(edge.piece), reason: edge.reason };
    })
    .sort((a, b) => (a.address < b.address ? -1 : 1));
}

/** Verteilt die DHCP-Bereiche des Netzes auf die Kindnetze (an den Kindgrenzen geteilt). */
function splitDhcpRanges(
  ranges: readonly { family: 4 | 6; start: Buffer; end: Buffer; description: string | null }[],
  children: readonly { id: number; prefix: IpPrefix }[],
  actorId: number,
) {
  const parts = [];
  for (const range of ranges) {
    const { start, end } = toRange(range.family, range);
    for (const child of children) {
      if (child.prefix.end < start || child.prefix.start > end) continue;
      const from = start > child.prefix.start ? start : child.prefix.start;
      const to = end < child.prefix.end ? end : child.prefix.end;
      parts.push({
        prefixId: child.id,
        family: range.family,
        start: ipToBuffer(range.family, from),
        end: ipToBuffer(range.family, to),
        startText: formatAddress({ family: range.family, value: from }),
        endText: formatAddress({ family: range.family, value: to }),
        description: range.description,
        createdBy: actorId,
      });
    }
  }
  return parts;
}

// --- Service ----------------------------------------------------------------------------

export const prefixService: PrefixService = {
  async list(actor, rawQuery) {
    const query = parseInput(prefixListQuerySchema, rawQuery);
    requirePermission(actor, 'prefix.read');
    return listPage(actor, query, false);
  },

  async get(actor, id) {
    const { visibility, record } = await loadForRead(actor, id, 'prefix.read');
    const extras = await loadExtras(readDb(), actor, visibility, [record], { withUsage: true });
    return toPrefixDto(actor, visibility, record, extras.get(id));
  },

  async children(actor, parentId, options = {}) {
    requirePermission(actor, 'prefix.read');
    const visibility = visibilityFor(actor);
    const db = readDb();
    if (parentId !== null) await loadForRead(actor, parentId, 'prefix.read');
    const records = await listChildRecords(db, visibility, parentId, { family: options.family });
    const extras = await loadExtras(db, actor, visibility, records, {
      withUsage: options.withUsage,
    });
    return records.map((record) =>
      toPrefixDto(actor, visibility, record, extras.get(record.row.id)),
    );
  },

  async ancestors(actor, id) {
    const { visibility, record } = await loadForRead(actor, id, 'prefix.read');
    const records = await findRecordsByPoints(
      readDb(),
      visibility,
      record.row.family,
      toPoints(candidateAncestors(rowPrefix(record.row))),
    );
    return records.map((ancestor) => toPrefixDto(actor, visibility, ancestor));
  },

  async createContainer(actor: Actor, rawInput: CreateContainerInput): Promise<PrefixStaffDto> {
    const input = parseInput(createContainerInputSchema, rawInput);
    requirePermission(actor, 'prefix.write');
    const prefix = parsePrefix(input.cidr);
    const cidr = formatPrefix(prefix);

    return runTx(async (tx) => {
      await lockAddressSpace(tx, prefix.family);
      const placement = await planPlacement(tx, prefix, {
        kind: 'container',
        requestedSiteId: input.siteId,
        authorize: (resource) => requirePermission(actor, 'prefix.write', resource),
      });
      if (placement.siteId !== null && placement.siteId !== placement.parent?.siteId) {
        await requireKnownSite(tx, actor, placement.siteId);
      }

      const values: NewPrefixRow = {
        ...toBlock(prefix),
        cidr,
        kind: 'container',
        role: 'standard',
        parentId: placement.parent?.id ?? null,
        siteId: placement.siteId,
        name: input.name ?? null,
        description: input.description ?? null,
        status: input.status,
        customerId: null,
        effectiveCustomerId: placement.effectiveCustomerId,
        internalNote: input.internalNote ?? null,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      };
      const id = await insertPrefix(tx, values);
      const adopted = await adoptDescendants(tx, actor, { id, cidr, prefix }, placement);

      await audit.record(tx, actor, {
        action: 'prefix.create',
        entityType: 'prefix',
        entityId: id,
        entityLabel: cidr,
        siteId: placement.siteId,
        customerId: placement.effectiveCustomerId,
        diff: audit.snapshot('created', {
          ...auditFields(values),
          ...reparentSummary('adoptedChildren', adopted),
        }),
      });
      return staffResult(tx, id);
    });
  },

  async updateContainer(actor: Actor, id, rawInput: UpdateContainerInput): Promise<PrefixStaffDto> {
    const input = parseInput(updateContainerInputSchema, rawInput);
    const { record: existing } = await loadForWrite(actor, id, 'prefix.write');
    const requireIsContainer = (row: PrefixRow) => {
      if (row.kind !== 'container') {
        throw new ConflictError('conflict', {
          detail: 'Netze werden ausschließlich über „Netz bearbeiten“ geändert.',
        });
      }
    };
    requireIsContainer(existing.row);

    return runTx(async (tx) => {
      // Ein Standortwechsel wirkt auf den gesamten Teilbaum – daher immer unter Adressraum-Sperre.
      await lockAddressSpace(tx, existing.row.family);
      const row = await lockVersioned(tx, id, input.version);
      requireIsContainer(row);
      requirePermission(actor, 'prefix.write', prefixRef(row));

      const changes: PrefixFieldUpdate = {};
      if (input.name !== undefined && input.name !== row.name) changes.name = input.name;
      if (input.description !== undefined && input.description !== row.description) {
        changes.description = input.description;
      }
      if (input.status !== undefined && input.status !== row.status) changes.status = input.status;
      if (input.internalNote !== undefined && input.internalNote !== row.internalNote) {
        changes.internalNote = input.internalNote;
      }

      let cascaded = 0;
      if (input.siteId !== undefined && input.siteId !== row.siteId) {
        const target = input.siteId;
        requirePermission(actor, 'prefix.write', {
          siteId: target,
          customerId: row.effectiveCustomerId,
        });
        const parent = row.parentId
          ? await findPrefix(tx, systemVisibility('Standort des Elternprefix prüfen'), row.parentId)
          : null;
        if (parent && parent.siteId !== null && parent.siteId !== target) {
          throw new ConflictError('prefix_site_mismatch', {
            detail: `Der Elternprefix ${parent.cidr} gehört zu einem anderen Standort.`,
            details: { cidr: row.cidr, parent: parent.cidr },
          });
        }
        if (target !== null) {
          await requireKnownSite(tx, actor, target);
          const block = toBlock(rowPrefix(row));
          const below = await descendantSiteIds(tx, block);
          // Wer den Standort vererbt, ändert jeden betroffenen Prefix – Recht je bisherigem Standort.
          for (const siteId of below) {
            if (siteId !== target) requirePermission(actor, 'prefix.write', { siteId });
          }
          const foreign = below.filter((s) => s !== null && s !== target && s !== row.siteId);
          const vlanConflicts = await descendantVlanMismatches(tx, block, target);
          if (foreign.length > 0 || vlanConflicts.length > 0) {
            throw new ConflictError('prefix_site_mismatch', {
              detail:
                foreign.length > 0
                  ? `${row.cidr} enthält Prefixe anderer Standorte.`
                  : `${row.cidr} enthält Netze mit VLANs eines anderen Standorts.`,
              details: { cidr: row.cidr, vlanConflicts },
            });
          }
          cascaded = await cascadeSite(tx, block, target, actor.userId);
        }
        changes.siteId = target;
      }

      if (Object.keys(changes).length === 0) return staffResult(tx, id);
      if (!(await updatePrefixFields(tx, id, row.version, changes, actor.userId))) {
        throw new VersionConflictError();
      }
      const diff = audit.diff(auditFields(row), changes) ?? {};
      await audit.record(tx, actor, {
        action: 'prefix.update',
        entityType: 'prefix',
        entityId: id,
        entityLabel: row.cidr,
        siteId: changes.siteId !== undefined ? changes.siteId : row.siteId,
        customerId: row.effectiveCustomerId,
        diff: cascaded > 0 ? { ...diff, siteInheritedBy: cascaded } : diff,
      });
      return staffResult(tx, id);
    });
  },

  async remove(actor: Actor, id, rawInput: DeletePrefixInput): Promise<void> {
    const input = parseInput(deletePrefixInputSchema, rawInput);
    const { record: existing } = await loadForWrite(actor, id, 'prefix.write');

    await runTx(async (tx) => {
      await lockAddressSpace(tx, existing.row.family);
      const row = await lockVersioned(tx, id, input.version);
      requirePermission(actor, 'prefix.write', prefixRef(row));
      // Eine direkte Zuweisung hat einen offenen Eintrag in der Zuweisungshistorie und vererbt
      // `effective_customer_id` an den Teilbaum – erst entziehen, dann löschen.
      if (row.customerId !== null) {
        throw new ConflictError('assigned_to_customer', {
          detail: `${row.cidr} ist einem Kunden zugewiesen.`,
        });
      }
      if (row.kind === 'container') {
        const children = await childRows(tx, id);
        await setParent(
          tx,
          children.map((child) => child.id),
          row.parentId,
        );
        if (!(await softDeletePrefix(tx, id, row.version, actor.userId))) {
          throw new VersionConflictError();
        }
        await audit.record(tx, actor, {
          action: 'prefix.delete',
          entityType: 'prefix',
          entityId: id,
          entityLabel: row.cidr,
          siteId: row.siteId,
          customerId: row.effectiveCustomerId,
          diff: audit.snapshot('snapshot', {
            ...auditFields(row),
            ...reparentSummary('movedChildren', children.length),
          }),
        });
        await recordReparents(tx, actor, children, id, row.parentId);
        return;
      }

      const occupied = await countNonGatewayAddresses(tx, id);
      if (occupied > 0) {
        throw new ConflictError('network_not_empty', {
          detail: `${row.cidr} enthält noch ${occupied} Adressen.`,
          details: { addresses: occupied },
        });
      }
      const snapshot = await loadNetworkSnapshot(tx, id);
      await withNetworkEditContext(tx, () => deleteGatewayRows(tx, id));
      if (!(await softDeletePrefix(tx, id, row.version, actor.userId))) {
        throw new VersionConflictError();
      }
      await audit.record(tx, actor, {
        action: 'network.delete',
        entityType: 'network',
        entityId: id,
        entityLabel: row.cidr,
        siteId: row.siteId,
        customerId: row.effectiveCustomerId,
        diff: audit.snapshot('snapshot', {
          ...auditFields(row),
          settings: snapshot.settings
            ? {
                vlanId: snapshot.settings.vlanId,
                dnsDomain: snapshot.settings.dnsDomain,
                dhcpMode: snapshot.settings.dhcpMode,
                dhcpNote: snapshot.settings.dhcpNote,
              }
            : null,
          dnsServers: snapshot.dnsServers,
          dhcpRanges: snapshot.dhcpRanges.map((r) => ({
            start: r.startText,
            end: r.endText,
            description: r.description,
          })),
          gateways: snapshot.gateways.map((g) => ({
            address: g.address,
            role: g.role,
            groupNo: g.groupNo,
            priority: g.priority,
            device: g.device,
            isDefaultRoute: g.isDefaultRoute,
            note: g.note,
          })),
        }),
      });
    });
  },

  async restore(actor: Actor, id): Promise<RestoreResultDto> {
    const { record: existing } = await loadForWrite(actor, id, 'prefix.write', {
      includeDeleted: true,
    });
    const notDeleted = () =>
      new ConflictError('conflict', { detail: `${existing.row.cidr} ist nicht gelöscht.` });
    if (!existing.row.deletedAt) throw notDeleted();

    return runTx(async (tx) => {
      await lockAddressSpace(tx, existing.row.family);
      const row = await lockPrefixAnyState(tx, id);
      if (!row) throw notFound();
      if (!row.deletedAt) throw notDeleted();
      const prefix = rowPrefix(row);

      // Überlappung und Hierarchie werden neu geprüft – seit dem Löschen kann sich alles geändert haben.
      const placement = await planPlacement(tx, prefix, {
        kind: row.kind,
        requestedSiteId: row.siteId,
        authorize: (resource) => requirePermission(actor, 'prefix.write', resource),
      });
      if (
        placement.siteId !== null &&
        !(await findSite(
          tx,
          systemVisibility('Wiederherstellen: Standort prüfen'),
          placement.siteId,
        ))
      ) {
        throw new ConflictError('prefix_site_mismatch', {
          detail: 'Der Standort des Prefix wurde inzwischen gelöscht.',
        });
      }

      await undeletePrefix(
        tx,
        id,
        {
          parentId: placement.parent?.id ?? null,
          siteId: placement.siteId,
          // Eine eigene Zuweisung bleibt maßgeblich, sonst erbt der Prefix vom Elternteil.
          effectiveCustomerId: row.customerId ?? placement.effectiveCustomerId,
        },
        actor.userId,
      );
      const adopted = await adoptDescendants(tx, actor, { id, cidr: row.cidr, prefix }, placement);

      let suggestedGateways: Record<string, unknown>[] = [];
      let vlanCleared = false;
      if (row.kind === 'network') {
        vlanCleared = await clearStaleVlan(tx, id, placement.siteId);
        const snapshot = await findDeleteSnapshot(tx, id);
        if (Array.isArray(snapshot?.gateways)) {
          suggestedGateways = snapshot.gateways.filter(
            (g): g is Record<string, unknown> => typeof g === 'object' && g !== null,
          );
        }
      }

      await audit.record(tx, actor, {
        action: 'prefix.restore',
        entityType: 'prefix',
        entityId: id,
        entityLabel: row.cidr,
        siteId: placement.siteId,
        customerId: row.customerId ?? placement.effectiveCustomerId,
        diff: {
          restored: {
            parentId: placement.parent?.id ?? null,
            siteId: placement.siteId,
            ...reparentSummary('adoptedChildren', adopted),
            ...(vlanCleared ? { vlanCleared: true } : {}),
          },
        },
      });
      return { prefix: await staffResult(tx, id), suggestedGateways };
    });
  },

  async listTrash(actor: Actor, rawQuery: PrefixListQuery): Promise<Page<PrefixStaffDto>> {
    const query = parseInput(prefixListQuerySchema, rawQuery);
    requirePermission(actor, 'prefix.write');
    // `prefix.write` haben nur Betreiberrollen – das Ergebnis ist immer das Staff-DTO.
    return (await listPage(actor, query, true)) as Page<PrefixStaffDto>;
  },

  async freeBlocks(actor: Actor, id): Promise<FreeBlockDto[]> {
    const { record } = await loadForRead(actor, id, 'prefix.next_free');
    requireContainer(record.row);
    const children = await occupiedRanges(readDb(), record.row);
    return findFreeBlocks(rowPrefix(record.row), children).map(toFreeBlockDto);
  },

  async nextFree(actor: Actor, id, rawQuery: NextFreeQuery): Promise<FreeBlockDto[]> {
    const query = parseInput(nextFreeQuerySchema, rawQuery);
    const { record } = await loadForRead(actor, id, 'prefix.next_free');
    requireContainer(record.row);
    requireChildLength(record.row, query.prefixLen);
    // Vorschau ohne Sperre (A §3.1) – verbindlich ist erst die Suche in `allocate()`.
    const children = await occupiedRanges(readDb(), record.row);
    return nextFreePrefixes(
      rowPrefix(record.row),
      children,
      query.prefixLen,
      query.count,
      query.strategy,
    ).map(toFreeBlockDto);
  },

  async allocate(
    actor: Actor,
    containerId,
    rawInput: AllocateNetworkInput,
  ): Promise<NetworkStaffDto> {
    const input = parseInput(allocateNetworkInputSchema, rawInput);
    const { record: existing } = await loadForWrite(actor, containerId, 'prefix.allocate');
    requireContainer(existing.row);
    requireChildLength(existing.row, input.prefixLen);
    // Eingabe, Grobrechte, Begründung und Re-Auth des Netzes prüfen, bevor gesperrt wird. Das
    // CIDR steht erst unter Sperre fest; bis dahin dient der Container als Platzhalter.
    prepareCreateNetwork(actor, { ...input.network, cidr: existing.row.cidr });

    return runTx(async (tx) => {
      await lockAddressSpace(tx, existing.row.family);
      const container = await lockPrefix(tx, containerId);
      if (!container) throw notFound();
      requireContainer(container);
      requirePermission(actor, 'prefix.allocate', prefixRef(container));

      // Suche unter Sperre wiederholen – die Vorschau aus `nextFree()` kann überholt sein.
      const [free] = nextFreePrefixes(
        rowPrefix(container),
        await occupiedRanges(tx, container),
        input.prefixLen,
        1,
        input.strategy,
      );
      if (!free) {
        throw new ConflictError('prefix_exhausted', {
          detail: `In ${container.cidr} ist kein /${input.prefixLen} mehr frei.`,
          details: { container: container.cidr, prefixLen: input.prefixLen },
        });
      }
      const cidr = formatPrefix(free);
      const network = await createNetworkInTx(tx, actor, { ...input.network, cidr });

      await audit.record(tx, actor, {
        action: 'prefix.allocate',
        entityType: 'prefix',
        entityId: container.id,
        entityLabel: container.cidr,
        siteId: container.siteId,
        customerId: container.effectiveCustomerId,
        diff: { allocated: { cidr, networkId: network.prefix.id, strategy: input.strategy } },
      });
      return network;
    });
  },

  async split(actor: Actor, id, rawInput: SplitPrefixInput): Promise<SplitResultDto> {
    const input = parseInput(splitPrefixInputSchema, rawInput);
    const { visibility, record: existing } = await loadForWrite(actor, id, 'prefix.write');
    const pieces = splitPieces(rowPrefix(existing.row), input.prefixLen);
    const cidrs = pieces.map(formatPrefix);

    return runTx(async (tx) => {
      // Die Vorschau (`dryRun`) liest ohne Sperre; verbindlich ist die Prüfung beim Ausführen.
      if (!input.dryRun) await lockAddressSpace(tx, existing.row.family);
      const row = input.dryRun ? await findPrefix(tx, visibility, id) : await lockPrefix(tx, id);
      if (!row) throw notFound();
      if (row.version !== input.version) throw new VersionConflictError();
      requirePermission(actor, 'prefix.write', prefixRef(row));

      if (row.kind === 'container') {
        if ((await childRows(tx, id)).length > 0) {
          throw new ConflictError('prefix_not_empty', {
            detail: `${row.cidr} enthält bereits Prefixe und kann nicht aufgeteilt werden.`,
          });
        }
      }
      const conflicts = row.kind === 'network' ? await splitConflicts(tx, row, pieces) : [];
      if (input.dryRun) return { applied: false, children: cidrs, conflicts };
      if (conflicts.length > 0) {
        throw new ConflictError('split_conflict', {
          detail: `${conflicts.length} Adressen würden zur Netz- oder Broadcastadresse eines Kindnetzes.`,
          details: { conflicts, children: cidrs },
        });
      }

      // Kinder erben Art, Standort, Rolle, Status und den effektiven Kunden des Elternteils.
      await insertPrefixes(
        tx,
        pieces.map((piece, index) => ({
          ...toBlock(piece),
          cidr: cidrs[index]!,
          kind: row.kind,
          role: row.role,
          parentId: id,
          siteId: row.siteId,
          status: row.status,
          customerId: null,
          effectiveCustomerId: row.effectiveCustomerId,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        })),
      );

      let movedAddresses = 0;
      if (row.kind === 'network') {
        // Das Netz wird zum Container; Einstellungen, DHCP-Bereiche und Adressen wandern in die
        // Kindnetze. Gateway-Zeilen bleiben unverändert in dem Kind, das sie enthält.
        const children = (await childRows(tx, id)).map((child) => ({
          id: child.id,
          prefix: rowPrefix(child),
        }));
        await moveSettingsToChildren(
          tx,
          id,
          children.map((c) => c.id),
          actor.userId,
        );
        await replaceDhcpRangesForSplit(
          tx,
          id,
          splitDhcpRanges(await dhcpRangesOf(tx, [id]), children, actor.userId),
        );
        movedAddresses = await withNetworkEditContext(tx, () => moveAddressesToChildren(tx, id));
        if ((await countAddresses(tx, id)) > 0) {
          throw new Error(`split: Adressen von ${row.cidr} wurden nicht vollständig verteilt`);
        }
      }
      if (!(await updatePrefixFields(tx, id, row.version, { kind: 'container' }, actor.userId))) {
        throw new VersionConflictError();
      }

      await audit.record(tx, actor, {
        action: 'prefix.split',
        entityType: 'prefix',
        entityId: id,
        entityLabel: row.cidr,
        siteId: row.siteId,
        customerId: row.effectiveCustomerId,
        diff: {
          ...(row.kind === 'network' ? { kind: ['network', 'container'] } : {}),
          split: { prefixLen: input.prefixLen, children: cidrs, movedAddresses },
        },
      });
      return { applied: true, children: cidrs, conflicts: [] };
    });
  },

  async usage(actor: Actor, id): Promise<UsageDto> {
    const { visibility, record } = await loadForRead(actor, id, 'prefix.read');
    const usage = (await computeUsage(readDb(), visibility, [record])).get(id);
    if (!usage) throw notFound();
    return usage;
  },
};
