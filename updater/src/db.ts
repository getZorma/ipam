/**
 * Direkter SQL-Zugriff des Updaters (Benutzer `ipam_migrate`) – bewusst ohne Code aus `src/`:
 *
 * - Wartungsmodus: `system_state.state_key = 'maintenance'` nach `maintenanceStateSchema`.
 * - Schema-Meta lesen (`schema_meta`) für Backup-Metadaten.
 * - Audit-Löschlauf (`ipamctl audit-purge`): `DELETE` auf `audit_log` nur mit
 *   `@ipam_audit_purge = 1` (Trigger `audit_log_bd`), danach sofort zurückgesetzt.
 */
import mysql from 'mysql2/promise';
import {
  MAINTENANCE_STATE_KEY,
  SCHEMA_META_STATE_KEY,
  maintenanceStateSchema,
  schemaMetaSchema,
  type MaintenanceState,
  type SchemaMeta,
} from '@zorma-ipam/updater-contract';
import { readSecretFile, type DbConfig } from './config';

export interface Database {
  ping(): Promise<void>;
  getMaintenance(): Promise<MaintenanceState | null>;
  setMaintenance(state: MaintenanceState): Promise<void>;
  getSchemaMeta(): Promise<SchemaMeta | null>;
  /** Löscht Audit-Einträge älter als `days` Tage; Rückgabe: Anzahl gelöschter Zeilen. */
  purgeAudit(days: number, options?: { batchSize?: number }): Promise<number>;
  close(): Promise<void>;
}

export type DatabaseFactory = () => Promise<Database>;

export async function connectionOptions(db: DbConfig): Promise<mysql.ConnectionOptions> {
  return {
    host: db.host,
    port: db.port,
    user: db.user,
    password: await readSecretFile(db.passwordFile, 'DB-Passwort'),
    database: db.name,
    timezone: 'Z',
    charset: 'utf8mb4',
    connectTimeout: 10_000,
    multipleStatements: false,
  };
}

export class MariaDatabase implements Database {
  private constructor(private readonly conn: mysql.Connection) {}

  static async connect(options: mysql.ConnectionOptions): Promise<MariaDatabase> {
    const conn = await mysql.createConnection(options);
    await conn.query("SET time_zone = '+00:00'");
    return new MariaDatabase(conn);
  }

  async ping(): Promise<void> {
    await this.conn.query('SELECT 1');
  }

  private async readState(key: string): Promise<unknown> {
    const [rows] = await this.conn.query<mysql.RowDataPacket[]>(
      'SELECT `value` FROM `system_state` WHERE `state_key` = ?',
      [key],
    );
    const raw = rows[0]?.value as string | undefined;
    return raw === undefined ? null : JSON.parse(raw);
  }

  async getMaintenance(): Promise<MaintenanceState | null> {
    const value = await this.readState(MAINTENANCE_STATE_KEY);
    return value === null ? null : maintenanceStateSchema.parse(value);
  }

  async setMaintenance(state: MaintenanceState): Promise<void> {
    const value = JSON.stringify(maintenanceStateSchema.parse(state));
    await this.conn.execute(
      'INSERT INTO `system_state` (`state_key`, `value`, `updated_at`, `updated_by`) VALUES (?, ?, UTC_TIMESTAMP(3), NULL) ' +
        'ON DUPLICATE KEY UPDATE `value` = VALUES(`value`), `updated_at` = VALUES(`updated_at`), `updated_by` = NULL',
      [MAINTENANCE_STATE_KEY, value],
    );
  }

  async getSchemaMeta(): Promise<SchemaMeta | null> {
    try {
      const value = await this.readState(SCHEMA_META_STATE_KEY);
      return value === null ? null : schemaMetaSchema.parse(value);
    } catch (error) {
      // Leere Datenbank (Erstinstallation): Tabelle existiert noch nicht.
      if ((error as { code?: string }).code === 'ER_NO_SUCH_TABLE') return null;
      throw error;
    }
  }

  async purgeAudit(days: number, options: { batchSize?: number } = {}): Promise<number> {
    if (!Number.isInteger(days) || days < 1) throw new Error('Aufbewahrung muss ≥ 1 Tag sein');
    const batch = options.batchSize ?? 5000;
    let total = 0;
    await this.conn.query('SET @ipam_audit_purge = 1');
    try {
      for (;;) {
        const [result] = await this.conn.execute<mysql.ResultSetHeader>(
          'DELETE FROM `audit_log` WHERE `ts` < UTC_TIMESTAMP(3) - INTERVAL ? DAY ORDER BY `id` LIMIT ?',
          [String(days), String(batch)],
        );
        total += result.affectedRows;
        if (result.affectedRows < batch) break;
      }
    } finally {
      await this.conn.query('SET @ipam_audit_purge = NULL');
    }
    await this.conn.execute(
      'INSERT INTO `audit_log` (`actor_label`, `actor_type`, `auth_method`, `action`, `entity_type`, `diff`) ' +
        "VALUES ('ipamctl', 'system', 'system', 'system.audit.purged', 'audit_log', ?)",
      [JSON.stringify({ deleted: total, retentionDays: days })],
    );
    return total;
  }

  async close(): Promise<void> {
    await this.conn.end().catch(() => {});
  }
}

export function mariaDatabaseFactory(db: DbConfig): DatabaseFactory {
  return async () => MariaDatabase.connect(await connectionOptions(db));
}

/** Öffnet eine Verbindung, führt `fn` aus und schließt sie wieder. */
export async function withDatabase<T>(
  factory: DatabaseFactory,
  fn: (db: Database) => Promise<T>,
): Promise<T> {
  const db = await factory();
  try {
    return await fn(db);
  } finally {
    await db.close();
  }
}
