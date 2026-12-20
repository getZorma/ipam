/**
 * Datenbank der E2E-Tests: anlegen, migrieren, leeren. Schreibt nur das, was sich nicht über die
 * Anwendung anlegen lässt (Konten mit bekanntem Passwort, eine Session für den Seed) – alles
 * Fachliche entsteht über die REST-API und damit über die Services (siehe `seed.ts`).
 */
import { createHash, randomBytes } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import mysql, { type Connection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
import { runMigrations, seedBaseData } from '../../../scripts/lib/migrator.mjs';
import { DATABASE_ADMIN_URL, DATABASE_NAME, DATABASE_URL, PASSWORD, type TestUser } from './env';

function options(url: string) {
  const parsed = new URL(url);
  const database = parsed.pathname.replace(/^\//, '');
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 3306),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    ...(database ? { database } : {}),
    charset: 'utf8mb4',
    timezone: 'Z',
  };
}

export const connect = (): Promise<Connection> => mysql.createConnection(options(DATABASE_URL));

/** Datenbank anlegen (falls nötig) und auf den aktuellen Schemastand bringen. */
export async function ensureDatabase(): Promise<void> {
  if (!/^[A-Za-z0-9_]+$/.test(DATABASE_NAME)) {
    throw new Error(`Unzulässiger Datenbankname: ${DATABASE_NAME}`);
  }
  const admin = await mysql.createConnection(options(DATABASE_ADMIN_URL));
  try {
    await admin.query(
      `CREATE DATABASE IF NOT EXISTS \`${DATABASE_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
  } finally {
    await admin.end();
  }
  const conn = await connect();
  try {
    await runMigrations(conn);
    await seedBaseData(conn);
  } finally {
    await conn.end();
  }
}

/** Tabellen, die einen Lauf überdauern: Migrationsstand, Adressräume, Systemzustand. */
const KEEP = new Set(['__drizzle_migrations', 'address_spaces', 'system_state']);

/**
 * Alle Daten entfernen – bei laufendem Server (die Verbindungen des Pools bleiben gültig, weil
 * die Datenbank selbst bestehen bleibt).
 */
export async function resetData(conn: Connection): Promise<void> {
  const [tables] = await conn.query<RowDataPacket[]>(
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'`,
  );
  await conn.query('SET FOREIGN_KEY_CHECKS = 0');
  try {
    for (const { name } of tables as { name: string }[]) {
      if (KEEP.has(name)) continue;
      await conn.query(`TRUNCATE TABLE \`${name}\``);
    }
    // Einstellungen aus früheren Läufen (2FA-Richtlinie, Update-Prüfung) zurücksetzen.
    await conn.query(`DELETE FROM system_state WHERE state_key <> 'schema_meta'`);
  } finally {
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
  }
  await seedBaseData(conn);
}

let passwordHash: Promise<string> | undefined;
/** Argon2id mit den Parametern der Anwendung – einmal je Lauf gerechnet. */
const sharedPasswordHash = () =>
  (passwordHash ??= hash(PASSWORD, {
    algorithm: 2,
    memoryCost: 65_536,
    timeCost: 3,
    parallelism: 1,
  }));

/** Aktives lokales Konto mit dem gemeinsamen Testpasswort und einer Rolle. */
export async function insertUser(
  conn: Connection,
  user: TestUser,
  customerId: number | null,
): Promise<number> {
  const [result] = await conn.query<ResultSetHeader>(
    `INSERT INTO users (type, customer_id, email, display_name, locale, status, password_hash,
       password_changed_at, must_change_password, entra_link_pending)
     VALUES (?, ?, ?, ?, 'de', 'active', ?, UTC_TIMESTAMP(3), 0, 0)`,
    [
      customerId ? 'customer' : 'staff',
      customerId,
      user.email,
      user.displayName,
      await sharedPasswordHash(),
    ],
  );
  const userId = result.insertId;
  await conn.query(
    `INSERT INTO role_assignments (user_id, role, scope_type, site_id, customer_id, source)
     VALUES (?, ?, ?, NULL, ?, 'manual')`,
    [userId, user.role, customerId ? 'customer' : 'global', customerId],
  );
  return userId;
}

/**
 * Session für den Seed (wie nach einem Login, mit frischer Authentifizierung). Liefert den Wert
 * des Session-Cookies; in der Datenbank steht – wie immer – nur der SHA-256.
 */
export async function insertSession(conn: Connection, userId: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await conn.query(
    `INSERT INTO sessions (user_id, token_hash, auth_method, stage, reauth_at, idle_expires_at,
       absolute_expires_at, ip, user_agent)
     VALUES (?, ?, 'password', 'active', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3) + INTERVAL 1 HOUR,
       UTC_TIMESTAMP(3) + INTERVAL 1 HOUR, '127.0.0.1', 'e2e-seed')`,
    [userId, createHash('sha256').update(token, 'utf8').digest()],
  );
  return token;
}

export async function deleteSeedSessions(conn: Connection): Promise<void> {
  await conn.query(`DELETE FROM sessions WHERE user_agent = 'e2e-seed'`);
}

/** Führt eine Abfrage auf der Testdatenbank aus (nur für Testvorbereitung und -kontrolle). */
export async function query<T extends RowDataPacket = RowDataPacket>(
  sqlText: string,
  params: unknown[] = [],
): Promise<T[]> {
  const conn = await connect();
  try {
    const [rows] = await conn.query<T[]>(sqlText, params);
    return rows;
  } finally {
    await conn.end();
  }
}

/**
 * Lässt die letzte Authentifizierung aller Sessions eines Kontos altern – so, als wäre die
 * Anmeldung `minutes` Minuten her. Damit verlangen geschützte Aktionen die Re-Authentifizierung.
 */
export async function ageReauth(email: string, minutes: number): Promise<void> {
  await query(
    `UPDATE sessions s JOIN users u ON u.id = s.user_id
     SET s.reauth_at = UTC_TIMESTAMP(3) - INTERVAL ? MINUTE WHERE u.email = ?`,
    [minutes, email],
  );
}
