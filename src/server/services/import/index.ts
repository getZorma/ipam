/**
 * CSV-Import in zwei Schritten (AP-16, A §3.6):
 *   1. `validate`: Hochladen + Probelauf – schreibt nur `import_jobs` (Bericht je Zeile).
 *   2. `commit`: ausdrückliches Übernehmen; die Zeilen werden unmittelbar davor erneut gegen den
 *      aktuellen Datenstand geprüft und dann über die Fachservices geschrieben.
 *
 * Alles-oder-nichts: Ohne `skipInvalid` wird nur übernommen, wenn die erneute Prüfung ohne
 * Fehler und Konflikte bleibt. Weil die Fachservices je Aufruf eigene Transaktionen verwenden,
 * kann ein späterer Fehler (Wettlauf mit parallelen Änderungen) bereits geschriebene Zeilen
 * nicht zurückrollen – der Job wird dann `failed` und der Bericht nennt, was übernommen wurde.
 */
import 'server-only';
import { requirePermission } from '../../authz/can';
import type { Actor } from '../../authz/types';
import {
  type CommitImportInput,
  IMPORT_MAX_BYTES,
  type ImportJobDto,
  type ImportRowReport,
  type ImportService,
  type ImportUpload,
  importOptionsSchema,
} from '../../contracts/import-export';
import { audit } from '../../audit';
import type { Id } from '../../contracts/common';
import type { ImportType } from '../../contracts/enums';
import { type ParsedCsv, parseCsv } from '../../csv';
import { withTx } from '../../db/tx';
import { ConflictError, NotFoundError, PayloadTooLargeError, isAppError } from '../../errors';
import { readDb } from '../../repo/base';
import {
  claimImportJob,
  expireImportJobs,
  findImportJob,
  insertImportJob,
  updateImportJob,
} from '../../repo/import-repo';
import type { ImportJobRow } from '../../repo/rows';
import { addressImport } from './addresses';
import { prefixImport } from './prefixes';
import { type Evaluated, type ImportKind, rowFromError } from './types';

const KINDS = {
  addresses: addressImport,
  prefixes: prefixImport,
} as const satisfies Record<ImportType, unknown>;

const JOB_TTL_MS = 24 * 3600_000;
const KEEP_JOBS_MS = 30 * 24 * 3600_000;

type Stats = { total: number; ok: number; errors: number; conflicts: number };

function statsOf(reports: readonly ImportRowReport[]): Stats {
  const count = (result: ImportRowReport['result']) =>
    reports.filter((r) => r.result === result).length;
  return {
    total: reports.length,
    ok: count('ok'),
    errors: count('error'),
    conflicts: count('conflict'),
  };
}

function toDto(row: ImportJobRow): ImportJobDto {
  const stats = (row.stats ?? {}) as Partial<Stats>;
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    filename: row.filename,
    options: importOptionsSchema.parse(row.options ?? {}),
    stats: {
      total: stats.total ?? 0,
      ok: stats.ok ?? 0,
      errors: stats.errors ?? 0,
      conflicts: stats.conflicts ?? 0,
    },
    report: (row.report ?? []) as ImportRowReport[],
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    committedAt: row.committedAt ? row.committedAt.toISOString() : null,
  };
}

const isSuperadmin = (actor: Actor) =>
  actor.grants.some((g) => g.role === 'superadmin' && g.scope.type === 'global');

/** Job laden: nur Ersteller oder Superadmin; sonst 404 (verrät keine fremden Jobs). */
async function loadJob(actor: Actor, jobId: Id): Promise<ImportJobRow> {
  const row = await findImportJob(readDb(), jobId);
  if (!row || (row.userId !== actor.userId && !isSuperadmin(actor))) {
    throw new NotFoundError('import_job');
  }
  requirePermission(actor, row.type === 'addresses' ? 'import.addresses' : 'import.prefixes');
  return row;
}

interface StoredPayload {
  headers: string[];
  rows: ParsedCsv['rows'];
}

export const importService: ImportService = {
  async validate(actor, type, upload: ImportUpload, rawOptions) {
    requirePermission(actor, type === 'addresses' ? 'import.addresses' : 'import.prefixes');
    if (upload.content.byteLength > IMPORT_MAX_BYTES) throw new PayloadTooLargeError();
    const options = importOptionsSchema.parse(rawOptions);
    const parsed = parseCsv(upload.content, options.delimiter);
    const kind = KINDS[type] as ImportKind<unknown>;
    const evaluated = await kind.evaluate(actor, parsed, options);
    const reports = evaluated.map((e) => e.report);
    const stats = statsOf(reports);

    const filename = upload.filename.replace(/[\r\n]+/g, ' ').slice(0, 255) || `${type}.csv`;
    const id = await withTx(async (tx) => {
      const jobId = await insertImportJob(tx, {
        userId: actor.userId,
        type,
        filename,
        options,
        stats,
        report: reports,
        payload: JSON.stringify({
          headers: parsed.headers,
          rows: parsed.rows,
        } satisfies StoredPayload),
        expiresAt: new Date(Date.now() + JOB_TTL_MS),
      });
      await audit.record(tx, actor, {
        action: 'import.validated',
        entityType: 'import_job',
        entityId: jobId,
        entityLabel: filename,
        diff: { type, ...stats },
      });
      return jobId;
    });
    const row = await findImportJob(readDb(), id);
    if (!row) throw new NotFoundError('import_job');
    return toDto(row);
  },

  async get(actor, jobId) {
    return toDto(await loadJob(actor, jobId));
  },

  async commit(actor, jobId, input: CommitImportInput) {
    const job = await loadJob(actor, jobId);
    if (job.status !== 'validated' || job.committedAt || job.expiresAt.getTime() <= Date.now()) {
      throw new ConflictError('import_not_committable', {
        detail: 'Der Import wurde bereits übernommen oder ist abgelaufen',
      });
    }
    const options = importOptionsSchema.parse(job.options ?? {});
    const payload = JSON.parse(job.payload ?? 'null') as StoredPayload | null;
    if (!payload) throw new ConflictError('import_not_committable');
    const kind = KINDS[job.type] as ImportKind<unknown>;

    // Erneut prüfen: Der Datenstand kann sich seit dem Probelauf geändert haben.
    const evaluated: Evaluated<unknown>[] = await kind.evaluate(actor, payload, options);
    const reports = evaluated.map((e) => e.report);
    const current = statsOf(reports);
    if (!input.skipInvalid && (current.errors > 0 || current.conflicts > 0)) {
      await withTx((tx) => updateImportJob(tx, job.id, { stats: current, report: reports }));
      throw new ConflictError('import_not_committable', {
        detail: 'Der Import enthält Fehler oder Konflikte',
        details: { ...current },
      });
    }
    const todo = evaluated
      .filter((e) => e.report.result === 'ok' && e.op !== null)
      .sort((a, b) => kind.order?.(a.op, b.op) ?? a.report.line - b.report.line);
    kind.preflight?.(
      actor,
      todo.map((e) => e.op),
    );

    const claimed = await withTx((tx) => claimImportJob(tx, job.id, new Date()));
    if (!claimed) throw new ConflictError('import_not_committable');

    const applied = new Set<number>();
    let failure: Evaluated<never> | null = null;
    for (const item of todo) {
      try {
        await kind.apply(actor, item.op, options);
        applied.add(item.report.line);
      } catch (error) {
        if (!isAppError(error)) throw error;
        failure = rowFromError(item.report.line, item.report.label, error);
        break;
      }
    }

    const finalReport: ImportRowReport[] = reports.map((r) => {
      if (applied.has(r.line)) return { ...r, code: 'applied' };
      if (failure && r.line === failure.report.line) return failure.report;
      return r;
    });
    const status = failure ? 'failed' : 'committed';
    await withTx(async (tx) => {
      await updateImportJob(tx, job.id, {
        status,
        stats: { ...statsOf(finalReport), applied: applied.size },
        report: finalReport,
        payload: null,
      });
      await audit.record(tx, actor, {
        action: 'import.committed',
        entityType: 'import_job',
        entityId: job.id,
        entityLabel: job.filename,
        diff: {
          type: job.type,
          status,
          applied: applied.size,
          skipped: current.errors + current.conflicts,
        },
        reason: options.reason ?? null,
      });
    });
    const row = await findImportJob(readDb(), job.id);
    if (!row) throw new NotFoundError('import_job');
    return toDto(row);
  },
};

/** Für den Scheduler: Jobs ablaufen lassen, Nutzdaten leeren, alte Jobs löschen. */
export async function expireImportJobsNow(now = new Date()) {
  return expireImportJobs(readDb(), now, new Date(now.getTime() - KEEP_JOBS_MS));
}
