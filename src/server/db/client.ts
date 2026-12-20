/**
 * Drizzle-Client (MariaDB über mysql2). Einzige Stelle, an der der Pool entsteht.
 *
 * Hinweise für alle Repos (in AP-00 gegen echtes MariaDB verifiziert):
 * - MariaDB kennt kein `RETURNING` über Drizzle: IDs über `.$returningId()` bzw. `insertId`.
 * - Keine Drizzle-Relational-Queries (`db.query.*` mit `with`): sie erzeugen LATERAL-Joins,
 *   die MariaDB nicht unterstützt. Joins ausschreiben.
 * - Zeiten sind UTC; jede Verbindung setzt `time_zone = '+00:00'`.
 * - Zugriff nur aus `src/server/repo/**` (dependency-cruiser); Services verwenden `withTx()`.
 */
import 'server-only';
import { type MySql2Database, drizzle } from 'drizzle-orm/mysql2';
import mysql, { type Pool } from 'mysql2/promise';
import { getDbConnectionConfig, getEnv } from '../config/env';
import * as schema from './schema';

export type Db = MySql2Database<typeof schema>;
/** Transaktions-Handle (gleiches Query-API wie {@link Db}). */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;

interface DbState {
  pool: Pool;
  db: Db;
}

// Über HMR-Neuladungen hinweg nur ein Pool.
const globalState = globalThis as typeof globalThis & { __ipamDb?: DbState };

function create(): DbState {
  const pool = mysql.createPool({
    ...getDbConnectionConfig(),
    connectionLimit: getEnv().DB_POOL_SIZE,
    charset: 'utf8mb4',
    timezone: 'Z',
    supportBigNumbers: true,
    multipleStatements: false,
    enableKeepAlive: true,
  });
  // Läuft vor der ersten Abfrage jeder neuen Verbindung (Befehle werden je Verbindung gereiht).
  pool.pool.on('connection', (connection) => {
    connection.query("SET time_zone = '+00:00'");
  });
  return { pool, db: drizzle(pool, { schema, mode: 'planetscale' }) };
}

function state(): DbState {
  globalState.__ipamDb ??= create();
  return globalState.__ipamDb;
}

export function getDb(): Db {
  return state().db;
}

export function getPool(): Pool {
  return state().pool;
}

/** Pool schließen (Tests, Skripte). */
export async function closeDb(): Promise<void> {
  const current = globalState.__ipamDb;
  globalState.__ipamDb = undefined;
  await current?.pool.end();
}
