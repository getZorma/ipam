/**
 * CSV-Export (AP-16, A §3.6): gestreamt in Blöcken, UTF-8 mit BOM, wählbares Trennzeichen,
 * CSV-Injection entschärft, nur sichtbare Daten. Kundenakteure erhalten die Spalten ihres
 * DTOs (keine internen Felder); `customers` gibt es nur für Betreiber.
 */
import 'server-only';
import { requirePermission } from '../authz/can';
import { visibilityFor } from '../authz/visibility';
import type { Actor } from '../authz/types';
import { audit } from '../audit';
import {
  type ExportKind,
  type ExportQuery,
  type ExportResult,
  type ExportService,
} from '../contracts/import-export';
import { type CsvCell, serializeCsv } from '../csv';
import { withTx } from '../db/tx';
import { ForbiddenError, NotFoundError } from '../errors';
import {
  type ExportBatch,
  type ExportCursor,
  type ExportFilter,
  exportAddresses,
  exportAssignments,
  exportCustomers,
  exportPrefixes,
} from '../repo/export-repo';
import { findPrefix, readDb } from '../repo/base';

type Header = readonly string[];
type Source = (after: ExportCursor | null) => Promise<ExportBatch<CsvCell[]>>;

interface Plan {
  header: Header;
  source: Source;
}

function plan(actor: Actor, kind: ExportKind, filter: ExportFilter): Plan {
  const db = readDb();
  const visibility = visibilityFor(actor);
  const staff = actor.type === 'staff';
  const map = <R>(batch: ExportBatch<R>, toRow: (row: R) => CsvCell[]): ExportBatch<CsvCell[]> => ({
    rows: batch.rows.map(toRow),
    next: batch.next,
  });

  switch (kind) {
    case 'prefixes':
      return {
        header: staff
          ? [
              'cidr',
              'kind',
              'role',
              'name',
              'description',
              'status',
              'site_code',
              'site',
              'customer_no',
              'customer',
              'effective_customer_no',
              'internal_note',
              'created_at',
              'updated_at',
            ]
          : ['cidr', 'kind', 'name', 'description', 'status', 'site'],
        source: async (after) =>
          map(await exportPrefixes(db, visibility, filter, after), (r) =>
            staff
              ? [
                  r.cidr,
                  r.kind,
                  r.role,
                  r.name,
                  r.description,
                  r.status,
                  r.siteCode,
                  r.siteName,
                  r.customerNo,
                  r.customerName,
                  r.effectiveCustomerNo,
                  r.internalNote,
                  r.createdAt,
                  r.updatedAt,
                ]
              : [r.cidr, r.kind, r.name, r.description, r.status, r.siteName],
          ),
      };
    case 'addresses':
      return {
        header: staff
          ? [
              'address',
              'network',
              'status',
              'hostname',
              'description',
              'mac',
              'customer_no',
              'customer',
              'staff_locked',
              'internal_note',
              'site_code',
              'updated_at',
            ]
          : ['address', 'network', 'status', 'hostname', 'description', 'mac'],
        source: async (after) =>
          map(await exportAddresses(db, visibility, filter, after), (r) =>
            staff
              ? [
                  r.address,
                  r.networkCidr,
                  r.status,
                  r.hostname,
                  r.description,
                  r.mac,
                  r.customerNo,
                  r.customerName,
                  r.staffLocked,
                  r.internalNote,
                  r.siteCode,
                  r.updatedAt,
                ]
              : // Gateway-Zeilen: Hostname = Routername, für Kunden intern.
                r.status === 'gateway'
                ? [r.address, r.networkCidr, r.status, null, null, null]
                : [r.address, r.networkCidr, r.status, r.hostname, r.description, r.mac],
          ),
      };
    case 'customers':
      return {
        header: [
          'customer_no',
          'name',
          'status',
          'contact_email',
          'require_2fa',
          'internal_note',
          'created_at',
        ],
        source: async (after) =>
          map(await exportCustomers(db, visibility, filter, after), (r) => [
            r.customerNo,
            r.name,
            r.status,
            r.contactEmail,
            r.require2fa,
            r.internalNote,
            r.createdAt,
          ]),
      };
    case 'assignments':
      return {
        header: staff
          ? ['customer_no', 'customer', 'type', 'range', 'assigned_at', 'released_at', 'note']
          : ['type', 'range', 'assigned_at', 'released_at'],
        source: async (after) =>
          map(await exportAssignments(db, visibility, filter, after), (r) =>
            staff
              ? [
                  r.customerNo,
                  r.customerName,
                  r.targetType,
                  r.range,
                  r.assignedAt,
                  r.releasedAt,
                  r.note,
                ]
              : [r.targetType, r.range, r.assignedAt, r.releasedAt],
          ),
      };
  }
}

export const exportService: ExportService = {
  async export(actor: Actor, kind: ExportKind, query: ExportQuery): Promise<ExportResult> {
    requirePermission(actor, 'export.csv');
    if (kind === 'customers' && actor.type !== 'staff') throw new ForbiddenError();

    const visibility = visibilityFor(actor);
    const filter: ExportFilter = {
      siteId: query.siteId,
      customerId: query.customerId,
      family: query.family,
      q: query.q,
    };
    if (query.prefixId !== undefined) {
      // Nicht sichtbarer Prefix ⇒ 404 (verrät nichts über fremde Mandanten).
      const prefix = await findPrefix(readDb(), visibility, query.prefixId);
      if (!prefix) throw new NotFoundError('prefix');
      filter.within = { family: prefix.family, start: prefix.start, end: prefix.end };
    }

    const { header, source } = plan(actor, kind, filter);
    await withTx((tx) =>
      audit.record(tx, actor, {
        action: 'export.created',
        entityType: 'export',
        entityId: null,
        entityLabel: kind,
        diff: {
          kind,
          delimiter: query.delimiter,
          filter: {
            siteId: query.siteId ?? null,
            customerId: query.customerId ?? null,
            prefixId: query.prefixId ?? null,
            family: query.family ?? null,
            q: query.q ?? null,
          },
        },
      }),
    );

    const { delimiter } = query;
    let cursor: ExportCursor | null = null;
    let first = true;
    let done = false;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          if (done) {
            controller.close();
            return;
          }
          const batch = await source(cursor);
          const rows = first ? [header as CsvCell[], ...batch.rows] : batch.rows;
          controller.enqueue(encoder.encode(serializeCsv(rows, { delimiter, bom: first })));
          first = false;
          cursor = batch.next;
          if (!batch.next) done = true;
        } catch (error) {
          controller.error(error);
        }
      },
    });

    const day = new Date().toISOString().slice(0, 10);
    return { filename: `${kind}-${day}.csv`, stream };
  },
};
