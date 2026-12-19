/**
 * DTO-Mapper und Auslastung für Prefixe (A §2.4, §3.4). Staff-Akteure erhalten das Staff-DTO,
 * Kundenakteure das Kunden-DTO ohne interne Felder (keine Notiz, keine Kundenzuordnung, keine
 * Versions-/Bearbeiterangaben, Elternprefix nur wenn er ihnen selbst gehört).
 */
import 'server-only';
import { bitLength, rangeSize, usableSize } from '@/lib/ip';
import type { Actor } from '../../authz/types';
import type { Visibility } from '../../authz/visibility';
import type {
  PrefixCustomerDto,
  PrefixDtoFor,
  PrefixStaffDto,
  UsageDto,
} from '../../contracts/prefixes';
import type { DbOrTx } from '../../db/tx';
import {
  type PrefixRecord,
  addressCounts,
  childSizeHistogram,
  countChildren,
  dhcpRangesOf,
} from '../../repo/prefix-repo';
import { ownsPrefix, rowPrefix, toRange } from './shared';

export interface DtoExtras {
  usage?: UsageDto;
  childCount?: number;
}

const iso = (date: Date) => date.toISOString();

function parentVisible(visibility: Visibility, record: PrefixRecord): boolean {
  if (record.row.parentId == null) return false;
  if (visibility.kind !== 'customers') return visibility.kind !== 'none';
  return (
    record.parentEffectiveCustomerId != null &&
    visibility.customerIds.includes(record.parentEffectiveCustomerId)
  );
}

export function toCustomerDto(
  record: PrefixRecord,
  visibility: Visibility,
  extras: DtoExtras = {},
): PrefixCustomerDto {
  const { row } = record;
  return {
    id: row.id,
    family: row.family,
    cidr: row.cidr,
    prefixLen: row.prefixLen,
    kind: row.kind,
    name: row.name,
    description: row.description,
    status: row.status,
    parentId: parentVisible(visibility, record) ? row.parentId : null,
    site: record.site,
    ...(extras.usage ? { usage: extras.usage } : {}),
  };
}

export function toStaffDto(record: PrefixRecord, extras: DtoExtras = {}): PrefixStaffDto {
  const { row } = record;
  return {
    id: row.id,
    family: row.family,
    cidr: row.cidr,
    prefixLen: row.prefixLen,
    kind: row.kind,
    name: row.name,
    description: row.description,
    status: row.status,
    parentId: row.parentId,
    site: record.site,
    ...(extras.usage ? { usage: extras.usage } : {}),
    role: row.role,
    customer:
      row.customerId != null
        ? { id: row.customerId, label: record.customerName ?? `#${row.customerId}` }
        : null,
    effectiveCustomer:
      row.effectiveCustomerId != null
        ? {
            id: row.effectiveCustomerId,
            label: record.effectiveCustomerName ?? `#${row.effectiveCustomerId}`,
          }
        : null,
    internalNote: row.internalNote,
    ...(extras.childCount !== undefined ? { childCount: extras.childCount } : {}),
    version: row.version,
    deletedAt: row.deletedAt ? iso(row.deletedAt) : null,
    createdAt: iso(row.createdAt),
    createdBy: row.createdBy,
    updatedAt: iso(row.updatedAt),
    updatedBy: row.updatedBy,
  };
}

/** Zielgruppe entscheidet `actor.type` – nie eine Eingabe des Clients. */
export function toPrefixDto<A extends Actor>(
  actor: A,
  visibility: Visibility,
  record: PrefixRecord,
  extras: DtoExtras = {},
): PrefixDtoFor<A> {
  return (
    actor.type === 'staff' ? toStaffDto(record, extras) : toCustomerDto(record, visibility, extras)
  ) as PrefixDtoFor<A>;
}

// --- Auslastung -------------------------------------------------------------------------

const UNIT_64 = 1n << 64n;

/** 0–100 mit einer Nachkommastelle. */
function percent(used: bigint, total: bigint): number | null {
  if (total <= 0n) return null;
  const tenths = (used * 1000n + total / 2n) / total;
  return Math.min(100, Number(tenths) / 10);
}

function containerUsage(record: PrefixRecord, childSizes: bigint): UsageDto {
  const own = rangeSize(rowPrefix(record.row));
  // IPv6: „n von m /64“ – Adresszahlen wären nicht lesbar (A §3.4).
  if (record.row.family === 6 && record.row.prefixLen <= 64) {
    return {
      unit: 'children',
      used: ((childSizes + UNIT_64 - 1n) / UNIT_64).toString(),
      total: (own / UNIT_64).toString(),
      percent: percent(childSizes, own),
    };
  }
  return {
    unit: 'children',
    used: childSizes.toString(),
    total: own.toString(),
    percent: percent(childSizes, own),
  };
}

/**
 * Auslastung je Prefix mit einer gruppierten Abfrage je Art (Container, Netze) – nicht je Zeile.
 *
 * - IPv4-Netz: belegte Adressen + DHCP-Bereiche / nutzbare Adressen.
 * - IPv6-Netz: nur die Anzahl belegter Adressen (ein Prozentwert ist bei /64 bedeutungslos).
 * - Container: Summe der Größen direkter Kinder / eigene Größe.
 * - Kundensicht auf ein geteiltes Netz: nur die Anzahl der eigenen Adressen – die Belegung
 *   durch andere bleibt verborgen (A §2.2, Fußnote 2).
 */
export async function computeUsage(
  db: DbOrTx,
  visibility: Visibility,
  records: readonly PrefixRecord[],
): Promise<Map<number, UsageDto>> {
  const result = new Map<number, UsageDto>();
  const containers = records.filter((r) => r.row.kind === 'container');
  const networks = records.filter((r) => r.row.kind === 'network');
  const shared =
    visibility.kind === 'customers' ? networks.filter((r) => !ownsPrefix(visibility, r.row)) : [];
  const full = networks.filter((r) => !shared.includes(r));

  if (containers.length) {
    const sums = new Map<number, bigint>();
    for (const entry of await childSizeHistogram(
      db,
      containers.map((c) => c.row.id),
    )) {
      const parent = containers.find((c) => c.row.id === entry.parentId);
      if (!parent) continue;
      const size = 1n << BigInt(bitLength(parent.row.family) - entry.prefixLen);
      sums.set(entry.parentId, (sums.get(entry.parentId) ?? 0n) + size * BigInt(entry.n));
    }
    for (const container of containers) {
      result.set(container.row.id, containerUsage(container, sums.get(container.row.id) ?? 0n));
    }
  }

  if (full.length) {
    const ids = full.map((n) => n.row.id);
    const counts = await addressCounts(db, ids);
    const v4Ids = full.filter((n) => n.row.family === 4).map((n) => n.row.id);
    const dhcpSizes = new Map<number, bigint>();
    for (const range of await dhcpRangesOf(db, v4Ids)) {
      dhcpSizes.set(
        range.prefixId,
        (dhcpSizes.get(range.prefixId) ?? 0n) + rangeSize(toRange(range.family, range)),
      );
    }
    for (const network of full) {
      const count = counts.get(network.row.id) ?? { total: 0, outsideDhcp: 0 };
      if (network.row.family === 6) {
        result.set(network.row.id, {
          unit: 'count',
          used: String(count.total),
          total: null,
          percent: null,
        });
        continue;
      }
      const total = usableSize(rowPrefix(network.row));
      const used = BigInt(count.outsideDhcp) + (dhcpSizes.get(network.row.id) ?? 0n);
      result.set(network.row.id, {
        unit: 'addresses',
        used: used.toString(),
        total: total.toString(),
        percent: percent(used, total),
      });
    }
  }

  if (shared.length && visibility.kind === 'customers') {
    const counts = await addressCounts(
      db,
      shared.map((n) => n.row.id),
      { customerIds: visibility.customerIds },
    );
    for (const network of shared) {
      result.set(network.row.id, {
        unit: 'count',
        used: String(counts.get(network.row.id)?.total ?? 0),
        total: null,
        percent: null,
      });
    }
  }
  return result;
}

/** Zusätze je Listenseite: Kinderzahl (nur Staff, für die Baumansicht) und Auslastung. */
export async function loadExtras(
  db: DbOrTx,
  actor: Actor,
  visibility: Visibility,
  records: readonly PrefixRecord[],
  options: { withUsage?: boolean },
): Promise<Map<number, DtoExtras>> {
  const extras = new Map<number, DtoExtras>();
  const usage = options.withUsage ? await computeUsage(db, visibility, records) : null;
  const containerIds = records.filter((r) => r.row.kind === 'container').map((r) => r.row.id);
  const childCounts =
    actor.type === 'staff' ? await countChildren(db, visibility, containerIds) : null;
  for (const record of records) {
    const id = record.row.id;
    extras.set(id, {
      usage: usage?.get(id),
      childCount: childCounts
        ? record.row.kind === 'container'
          ? (childCounts.get(id) ?? 0)
          : 0
        : undefined,
    });
  }
  return extras;
}
