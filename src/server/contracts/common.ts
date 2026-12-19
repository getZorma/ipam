/**
 * Gemeinsame Bausteine aller Verträge.
 *
 * DTO-Konventionen (verbindlich für alle Pakete):
 * - IDs sind `number` (BIGINT UNSIGNED, < 2^53).
 * - Zeitpunkte sind ISO-8601-Strings in UTC (`2026-12-19T10:00:00.000Z`).
 * - IP-Adressen/Prefixe sind kanonischer Text (`10.1.2.3`, `2001:db8::/48`); Binärwerte
 *   verlassen den Repo-Layer nie.
 * - Adressmengen, die 2^53 überschreiten können (IPv6), sind Dezimal-Strings.
 * - DTOs sind reine JSON-Daten (dürfen unverändert an Client-Komponenten und in API-Antworten).
 * - Eingabeschemata sind strikt (`z.strictObject`): unbekannte Felder führen zu 400 (A §2.3).
 *
 * Verträge sind frei von Server-Abhängigkeiten und dürfen im Client importiert werden
 * (react-hook-form verwendet dieselben Schemata wie der Server).
 */
import { z } from 'zod';
import { formatAddress, formatPrefix, tryParseAddress, tryParsePrefix } from '../../lib/ip/core';
import { normalizeMac } from '../../lib/ip/mac';
import { IP_FAMILIES } from './enums';

export type Id = number;

/** ID aus JSON oder aus Pfad-/Query-Parametern (String wird in eine Zahl gewandelt). */
export const idSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const ipFamilySchema = z.union([z.literal(IP_FAMILIES[0]), z.literal(IP_FAMILIES[1])]);

/** Query-Variante (String → Zahl). */
export const ipFamilyQuerySchema = z.coerce.number().pipe(ipFamilySchema);

/** Optimistische Sperre: `version` des geladenen Objekts (alternativ HTTP-Header `If-Match`). */
export const versionSchema = z.number().int().positive();

/** ISO-8601-Zeitpunkt (UTC) in DTOs. */
export const isoDateTimeSchema = z.iso.datetime();
export type IsoDateTime = string;

/** Dezimal-String für Mengen, die 2^53 überschreiten können. */
export const bigCountSchema = z.string().regex(/^\d+$/);
export type BigCount = string;

/** Einzelne IP-Adresse; Ausgabe kanonisch. Strikt nach A §1.1. */
export const ipAddressStringSchema = z
  .string()
  .trim()
  .max(45)
  .transform((value, ctx) => {
    const parsed = tryParseAddress(value);
    if (!parsed) {
      ctx.addIssue({ code: 'custom', message: 'invalid_ip_address' });
      return z.NEVER;
    }
    return formatAddress(parsed);
  });

/** CIDR ohne Host-Bits; Ausgabe kanonisch. */
export const cidrStringSchema = z
  .string()
  .trim()
  .max(43)
  .transform((value, ctx) => {
    const parsed = tryParsePrefix(value);
    if (!parsed) {
      ctx.addIssue({ code: 'custom', message: 'invalid_cidr' });
      return z.NEVER;
    }
    return formatPrefix(parsed);
  });

/** MAC-Adresse; Ausgabe kanonisch `aa:bb:cc:dd:ee:ff`. */
export const macStringSchema = z
  .string()
  .trim()
  .max(17)
  .transform((value, ctx) => {
    const mac = normalizeMac(value);
    if (!mac) {
      ctx.addIssue({ code: 'custom', message: 'invalid_mac' });
      return z.NEVER;
    }
    return mac;
  });

/** Leere Strings aus Formularen werden zu `null`. */
export const emptyToNull = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
    schema,
  );

/** Optionales, nullbares Textfeld mit Maximallänge. */
export const optionalText = (max: number) => emptyToNull(z.string().trim().max(max).nullable());

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const hostnameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(255)
  .regex(
    /^(?=.{1,255}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)(\.[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?)*\.?$/,
    {
      message: 'invalid_hostname',
    },
  );

/** Pflichtbegründung (Gateway-Änderungen, Überschreiben von VPN-Konflikten …). */
export const reasonSchema = z.string().trim().min(5).max(500);

// --- Paginierung (Keyset, A §3.7) ------------------------------------------------------

export const PAGE_LIMIT_DEFAULT = 50;
export const PAGE_LIMIT_MAX = 500;

export const pageQuerySchema = z.object({
  /** Opaker Cursor aus `nextCursor` der vorherigen Seite. */
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
});
export type PageQuery = z.infer<typeof pageQuerySchema>;

export interface Page<T> {
  items: T[];
  /** `null` = letzte Seite. */
  nextCursor: string | null;
}

export const pageSchema = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

/** Knappe Referenz auf ein anderes Objekt in DTOs. */
export const refSchema = z.object({ id: idSchema, label: z.string() });
export type Ref = z.infer<typeof refSchema>;

/** Erstellt-/Geändert-Angaben in Staff-DTOs. */
export const auditStampSchema = z.object({
  createdAt: isoDateTimeSchema,
  createdBy: idSchema.nullable(),
  updatedAt: isoDateTimeSchema,
  updatedBy: idSchema.nullable(),
});
export type AuditStamp = z.infer<typeof auditStampSchema>;

/** Pfad-Parameter `{ id }` der meisten Routen. */
export const idParamsSchema = z.object({ id: idSchema });
export type IdParams = z.infer<typeof idParamsSchema>;
