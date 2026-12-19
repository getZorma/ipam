/** Vertrag CSV-Import/-Export (AP-16, A §3.6). */
import { z } from 'zod';
import type { Actor } from '../authz/types';
import { type Id, idSchema, isoDateTimeSchema } from './common';
import { IMPORT_STATUSES, IMPORT_TYPES } from './enums';

export const CSV_DELIMITERS = [';', ','] as const;
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 10_000;

// --- Export -----------------------------------------------------------------------------

export const EXPORT_KINDS = ['prefixes', 'addresses', 'customers', 'assignments'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export const exportQuerySchema = z.object({
  /** `;` für deutsches Excel (Standard). */
  delimiter: z.enum(CSV_DELIMITERS).default(';'),
  siteId: idSchema.optional(),
  customerId: idSchema.optional(),
  /** Nur Adressen/Prefixe innerhalb dieses Prefix. */
  prefixId: idSchema.optional(),
  family: z.coerce
    .number()
    .pipe(z.union([z.literal(4), z.literal(6)]))
    .optional(),
  q: z.string().trim().max(100).optional(),
});
export type ExportQuery = z.infer<typeof exportQuerySchema>;

export interface ExportResult {
  filename: string;
  /** UTF-8 mit BOM; Zellen, die mit `=`, `+`, `-`, `@` beginnen, sind entschärft. */
  stream: ReadableStream<Uint8Array>;
}

export interface ExportService {
  /** Nur sichtbare Daten; Kunden erhalten die Spalten ihres DTOs. `customers` nur für Betreiber. */
  export(actor: Actor, kind: ExportKind, query: ExportQuery): Promise<ExportResult>;
}

// --- Import -----------------------------------------------------------------------------

export const importOptionsSchema = z.strictObject({
  delimiter: z.enum(CSV_DELIMITERS).default(';'),
  /** Adressimport: Zielnetz (sonst je Zeile über die Adresse bestimmt). */
  networkId: idSchema.optional(),
  /** Vorhandene Adressen aktualisieren statt als Konflikt zu melden. */
  updateExisting: z.boolean().default(false),
  /** Prefiximport mit Gateway-Spalten: Begründung wie bei „Netz bearbeiten“. */
  reason: z.string().trim().max(500).optional(),
});
export type ImportOptions = z.infer<typeof importOptionsSchema>;

export const importRowReportSchema = z.object({
  /** Zeilennummer in der Datei (1 = erste Datenzeile). */
  line: z.number().int(),
  result: z.enum(['ok', 'error', 'conflict']),
  /** Fehlercode (siehe problem.ts) bzw. Validierungscode. */
  code: z.string().nullable(),
  message: z.string().nullable(),
  /** Kurzform der Zeile zur Anzeige (z. B. Adresse/CIDR). */
  label: z.string().nullable(),
});
export type ImportRowReport = z.infer<typeof importRowReportSchema>;

export const importJobDtoSchema = z.object({
  id: idSchema,
  type: z.enum(IMPORT_TYPES),
  status: z.enum(IMPORT_STATUSES),
  filename: z.string(),
  options: importOptionsSchema,
  stats: z.object({
    total: z.number().int(),
    ok: z.number().int(),
    errors: z.number().int(),
    conflicts: z.number().int(),
  }),
  report: z.array(importRowReportSchema),
  createdAt: isoDateTimeSchema,
  expiresAt: isoDateTimeSchema,
  committedAt: isoDateTimeSchema.nullable(),
});
export type ImportJobDto = z.infer<typeof importJobDtoSchema>;

export const commitImportInputSchema = z.strictObject({
  /** Fehlerhafte Zeilen überspringen statt alles abzulehnen. */
  skipInvalid: z.boolean().default(false),
});
export type CommitImportInput = z.infer<typeof commitImportInputSchema>;

export interface ImportUpload {
  filename: string;
  content: Uint8Array;
}

export interface ImportService {
  /**
   * Schritt 1: Hochladen + Probelauf (schreibt nur `import_jobs`). Adressen gehen später durch
   * den Adress-Service (Gateways/`staff_locked` bleiben geschützt, Kunden nur in eigenen Netzen);
   * Prefixe mit Gateway-Spalten verlangen die Rechte von „Netz bearbeiten“.
   */
  validate(
    actor: Actor,
    type: (typeof IMPORT_TYPES)[number],
    upload: ImportUpload,
    options: ImportOptions,
  ): Promise<ImportJobDto>;
  /** Nur der Ersteller (oder Superadmin) sieht den Job. */
  get(actor: Actor, jobId: Id): Promise<ImportJobDto>;
  /** Schritt 2: Übernehmen in einer Transaktion (alles oder nichts bzw. `skipInvalid`). */
  commit(actor: Actor, jobId: Id, input: CommitImportInput): Promise<ImportJobDto>;
}
