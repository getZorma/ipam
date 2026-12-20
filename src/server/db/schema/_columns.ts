/**
 * Gemeinsame Spaltenbausteine für das Drizzle-Schema (A §1.2).
 *
 * Konventionen:
 * - Primärschlüssel: BIGINT UNSIGNED AUTO_INCREMENT, in TS als `number`.
 * - Zeiten: DATETIME(3) in UTC (Verbindung läuft mit time_zone = '+00:00').
 * - IP-Werte: BINARY(16), IPv4 links mit Nullen aufgefüllt (A §1.1) – in TS `Buffer`.
 * - JSON: LONGTEXT + CHECK (JSON_VALID(..)), (De-)Serialisierung in der App (A §0).
 * - Soft-Delete: `deleted_at`, `deleted_by` und generierte Spalte `live` (1 | NULL),
 *   die in jedem UNIQUE-Index steht.
 */
import { sql } from 'drizzle-orm';
import { bigint, customType, datetime, int, tinyint } from 'drizzle-orm/mysql-core';

/** BIGINT-UNSIGNED-Primärschlüssel. */
export const pk = () =>
  bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey();

/** Fremdschlüssel-/Verweisspalte passend zu {@link pk}. */
export const ref = (name: string) => bigint(name, { mode: 'number', unsigned: true });

/** DATETIME(3), UTC. */
export const ts = (name: string) => datetime(name, { mode: 'date', fsp: 3 });

export const nowDefault = sql`CURRENT_TIMESTAMP(3)`;

export const createdCols = () => ({
  createdAt: ts('created_at').notNull().default(nowDefault),
  createdBy: ref('created_by'),
});

export const auditCols = () => ({
  ...createdCols(),
  updatedAt: ts('updated_at')
    .notNull()
    .default(nowDefault)
    .$onUpdate(() => new Date()),
  updatedBy: ref('updated_by'),
});

/** Soft-Delete-Spalten inkl. generierter `live`-Spalte (1 = aktiv, NULL = gelöscht). */
export const softDeleteCols = () => ({
  deletedAt: ts('deleted_at'),
  deletedBy: ref('deleted_by'),
  live: tinyint('live').generatedAlwaysAs(sql`(IF(\`deleted_at\` IS NULL, 1, NULL))`, {
    mode: 'stored',
  }),
});

/** Optimistische Sperre. */
export const versionCol = () => int('version').notNull().default(1);

/** Adressfamilie 4 | 6. */
export const familyCol = (name = 'family') =>
  tinyint(name, { unsigned: true }).$type<4 | 6>().notNull();

/** BINARY(16) – IP-Adresse bzw. Bereichsgrenze. */
export const binary16 = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'binary(16)',
});

/** BINARY(32) – SHA-256-Hash (Session-, Einmal- und API-Tokens). */
export const binary32 = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'binary(32)',
});

/** JSON als LONGTEXT; die Tabelle ergänzt `CHECK (JSON_VALID(spalte))`. */
export const jsonText = <T>(name: string) =>
  customType<{ data: T; driverData: string }>({
    dataType: () => 'longtext',
    toDriver: (value) => JSON.stringify(value),
    fromDriver: (value) => JSON.parse(value) as T,
  })(name);
