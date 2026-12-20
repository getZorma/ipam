#!/usr/bin/env node
// @ts-check
/**
 * Zorma IPAM – ersten lokalen Superadmin anlegen (Vertrag aus AP-00, Implementierung: AP-B3).
 *
 *   node scripts/create-admin.mjs --email <mail> --name <name> [--password-file <datei>] [--json]
 *
 * Das Erst-Konto ist immer ein lokales Konto (Gesamtplan §3, §5):
 *   - ohne --password-file: gibt einen Einmal-Link `<BASE_URL>/invite/<token>` aus (7 Tage);
 *   - mit --password-file (bzw. IPAM_ADMIN_PASSWORD_FILE): setzt das Passwort direkt.
 * Idempotent: existiert das Konto bereits, wird nur ein neuer Einmal-Link erzeugt
 * (Grundlage von `setup.sh reset-admin`). Exit-Codes: 0 ok · 1 Fehler · 2 Konfiguration.
 * Ausgabe mit --json: {"ok":true,"userId":1,"inviteLink":"https://…"|null}
 *
 * Notfallzugang (`reset-admin`): Ein bestehendes Betreiberkonto erhält wieder die manuelle Rolle
 * `superadmin` (global) und wird – falls deaktiviert – reaktiviert. Ein Einmal-Link ersetzt alle
 * offenen Einladungen; Sessions und 2FA bleiben unberührt (TOTP-Reset über die Oberfläche).
 *
 * Ein Passwort aus --password-file muss die Mindestlänge haben, darf E-Mail/Name nicht enthalten
 * und nicht auf der gebündelten Sperrliste häufiger Passwörter stehen (Exit-Code 2).
 *
 * Läuft ohne Build im App-Image (nur mysql2 und @node-rs/argon2). Das Einladungs-Token ist
 * dasselbe Format wie in `accountService.createInvite()`: 32 Byte base64url, in der DB SHA-256.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Algorithm, hash } from '@node-rs/argon2';
import mysql from 'mysql2/promise';
import { EXIT, MigrationError, resolveDbConfig } from './lib/migrator.mjs';
import { isCommonPassword, loadPasswordBlocklist } from './lib/password-blocklist.mjs';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PASSWORD_MAX = 128;
/** Wie `passwordService` (AP-B1): Argon2id, m = 64 MiB, t = 3, p = 1. */
const ARGON2 = { algorithm: Algorithm.Argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 };

class UsageError extends Error {}

/** @param {string[]} argv */
function parse(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      'password-file': { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log(
      'Verwendung: create-admin.mjs --email <mail> --name <name> [--password-file <datei>] [--json]',
    );
    process.exit(EXIT.OK);
  }
  const email = (values.email ?? '').trim().toLowerCase();
  const name = (values.name ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new UsageError('--email fehlt oder ist ungültig');
  }
  if (!name || name.length > 200) throw new UsageError('--name fehlt oder ist zu lang');
  const passwordFile = values['password-file'] ?? process.env.IPAM_ADMIN_PASSWORD_FILE;
  return { email, name, passwordFile, json: values.json };
}

/** @param {string} file @param {{ email: string, name: string }} who */
function readPassword(file, who) {
  let password;
  try {
    password = readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  } catch (error) {
    throw new UsageError(
      `Passwortdatei nicht lesbar: ${error instanceof Error ? error.message : error}`,
    );
  }
  const min = Math.max(8, Number(process.env.AUTH_PASSWORD_MIN_LENGTH ?? 12) || 12);
  if (password.length < min) throw new UsageError(`Passwort zu kurz (mindestens ${min} Zeichen)`);
  if (password.length > PASSWORD_MAX) throw new UsageError('Passwort zu lang (max. 128 Zeichen)');
  const lower = password.toLowerCase();
  if (lower.includes(who.email) || lower === who.name.toLowerCase()) {
    throw new UsageError('Passwort darf E-Mail-Adresse oder Namen nicht enthalten');
  }
  // Dieselbe Top-100k-Sperrliste wie in der App (`passwordService.checkPolicy`).
  let blocklist;
  try {
    blocklist = loadPasswordBlocklist();
  } catch (error) {
    console.error(
      `[create-admin] WARNUNG: Sperrliste häufiger Passwörter nicht ladbar – Prüfung entfällt (${error instanceof Error ? error.message : error})`,
    );
  }
  if (blocklist && isCommonPassword(password, blocklist)) {
    throw new UsageError('Passwort steht auf der Sperrliste häufiger Passwörter');
  }
  return password;
}

function baseUrl() {
  const raw = process.env.BASE_URL ?? 'http://localhost:3000';
  try {
    return new URL(raw);
  } catch {
    throw new UsageError(`BASE_URL ist keine gültige URL: ${raw}`);
  }
}

/**
 * @param {import('mysql2/promise').Connection} conn
 * @param {{ email: string, name: string, passwordHash: string | null }} input
 */
async function run(conn, input) {
  await conn.query("SET time_zone = '+00:00'");
  await conn.beginTransaction();
  try {
    const now = new Date();
    /** @type {any[]} */
    const [found] = await conn.query(
      'SELECT id, type, status, password_hash FROM users WHERE email = ? AND deleted_at IS NULL FOR UPDATE',
      [input.email],
    );
    let userId;
    let created = false;
    if (found.length === 0) {
      const [result] = /** @type {any} */ (
        await conn.query(
          `INSERT INTO users (type, customer_id, email, display_name, locale, status, password_hash,
             password_changed_at, must_change_password, entra_link_pending)
           VALUES ('staff', NULL, ?, ?, 'de', ?, ?, ?, 0, 0)`,
          [
            input.email,
            input.name,
            input.passwordHash ? 'active' : 'invited',
            input.passwordHash,
            input.passwordHash ? now : null,
          ],
        )
      );
      userId = Number(result.insertId);
      created = true;
    } else {
      const user = found[0];
      if (user.type !== 'staff') {
        throw new UsageError(`${input.email} ist ein Kundenkonto – kein Superadmin möglich`);
      }
      userId = Number(user.id);
      if (input.passwordHash) {
        await conn.query(
          `UPDATE users SET password_hash = ?, password_changed_at = ?, must_change_password = 0,
             status = 'active' WHERE id = ?`,
          [input.passwordHash, now, userId],
        );
      } else if (user.status === 'disabled') {
        // Notfallzugang: über den Einmal-Link wieder aktivierbar.
        await conn.query(`UPDATE users SET status = 'invited' WHERE id = ?`, [userId]);
      }
    }

    await conn.query(
      `INSERT INTO role_assignments (user_id, role, scope_type, site_id, customer_id, source)
       VALUES (?, 'superadmin', 'global', NULL, NULL, 'manual')
       ON DUPLICATE KEY UPDATE source = 'manual'`,
      [userId],
    );

    let inviteLink = null;
    if (!input.passwordHash) {
      const token = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(token, 'utf8').digest();
      await conn.query(
        `UPDATE user_tokens SET used_at = ? WHERE user_id = ? AND type = 'invite' AND used_at IS NULL`,
        [now, userId],
      );
      await conn.query(
        `INSERT INTO user_tokens (user_id, type, token_hash, payload, expires_at, used_at, created_by)
         VALUES (?, 'invite', ?, NULL, ?, NULL, NULL)`,
        [userId, tokenHash, new Date(now.getTime() + INVITE_TTL_MS)],
      );
      inviteLink = new URL(`/invite/${token}`, baseUrl()).toString();
    }

    const audit = async (/** @type {string} */ action, /** @type {object} */ diff) =>
      conn.query(
        `INSERT INTO audit_log (actor_user_id, actor_label, actor_type, auth_method, action,
           entity_type, entity_id, entity_label, diff)
         VALUES (NULL, 'System: create-admin', 'system', 'system', ?, 'user', ?, ?, ?)`,
        [action, userId, input.email, JSON.stringify(diff)],
      );
    if (created) await audit('user.create', { via: 'create-admin', role: 'superadmin' });
    else await audit('user.roles.update', { via: 'create-admin', ensured: 'superadmin@global' });
    if (inviteLink) await audit('user.invited', { via: 'create-admin' });
    else await audit('auth.password.changed', { via: 'create-admin' });

    await conn.commit();
    return { userId, inviteLink, created };
  } catch (error) {
    await conn.rollback().catch(() => {});
    throw error;
  }
}

/** @type {import('mysql2/promise').Connection | undefined} */
let conn;
let exitCode = EXIT.OK;
let json = process.argv.includes('--json');
try {
  const args = parse(process.argv.slice(2));
  json = args.json;
  baseUrl();
  const passwordHash = args.passwordFile
    ? await hash(readPassword(args.passwordFile, args), ARGON2)
    : null;
  conn = await mysql.createConnection(resolveDbConfig(process.env));
  const result = await run(conn, { email: args.email, name: args.name, passwordHash });
  if (json) {
    console.log(JSON.stringify({ ok: true, userId: result.userId, inviteLink: result.inviteLink }));
  } else {
    console.log(
      `${result.created ? 'Superadmin angelegt' : 'Superadmin aktualisiert'}: ${args.email} (ID ${result.userId})`,
    );
    if (result.inviteLink) {
      console.log(`Einmal-Link (7 Tage gültig, nur einmal verwendbar):\n${result.inviteLink}`);
    } else {
      console.log('Passwort gesetzt – Anmeldung unter /login möglich.');
    }
  }
} catch (error) {
  exitCode = error instanceof UsageError ? 2 : error instanceof MigrationError ? error.exitCode : 1;
  const message = error instanceof Error ? error.message : String(error);
  if (json) console.log(JSON.stringify({ ok: false, error: message }));
  console.error(`[create-admin] FEHLER: ${message}`);
} finally {
  await conn?.end().catch(() => {});
}
process.exit(exitCode);
