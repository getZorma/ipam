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
 */
console.error('not implemented: AP-B3 (scripts/create-admin.mjs)');
process.exit(1);
