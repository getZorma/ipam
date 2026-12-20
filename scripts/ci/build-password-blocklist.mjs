#!/usr/bin/env node
// @ts-check
/**
 * Erzeugt `scripts/data/password-blocklist.txt.gz` – die gebündelte Sperrliste der 100 000
 * häufigsten Passwörter (Plan B §1.3).
 *
 *   node scripts/ci/build-password-blocklist.mjs            # lädt die Quelle und schreibt die Datei
 *   node scripts/ci/build-password-blocklist.mjs --check    # prüft nur die vorhandene Datei
 *   node scripts/ci/build-password-blocklist.mjs --source <datei>   # Quelle lokal statt Download
 *
 * Quelle: SecLists (MIT, © Daniel Miessler), Datei
 * `Passwords/Common-Credentials/xato-net-10-million-passwords-100000.txt` – früher
 * `10-million-password-list-top-100000.txt`. Commit und SHA-256 der Quelle sind unten fest
 * eingetragen: Derselbe Aufruf liefert immer dieselbe Liste, ein veränderter Download bricht ab.
 * Lizenzhinweis: THIRD_PARTY_NOTICES.md.
 *
 * Aufbereitung: Kleinschreibung (die Prüfung vergleicht ohne Groß-/Kleinschreibung), leere Zeilen
 * und Duplikate entfernt, sortiert, ein Eintrag je Zeile, gzip mit fester Zeit (mtime 0).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';

export const SOURCE = Object.freeze({
  repository: 'https://github.com/danielmiessler/SecLists',
  commit: 'c205c36a445bff37f8e58a9ec829105cd4975c58',
  path: 'Passwords/Common-Credentials/xato-net-10-million-passwords-100000.txt',
  sha256: '1472aafa2561df5e3293aee252aee3ca660c12b399a283cf808bb01b39be388b',
  license: 'MIT',
});

/** SHA-256 der aufbereiteten Liste (entpackt) – ändert sich nur zusammen mit {@link SOURCE}. */
export const CONTENT_SHA256 = 'bfc11b13eae760028219692b50590aeb660d2457abd0e4ea95806a540af9a8f4';
/** Mindestzahl der Einträge nach dem Entfernen von Duplikaten. */
export const MIN_ENTRIES = 95_000;

const OUTPUT = path.resolve(import.meta.dirname, '../data/password-blocklist.txt.gz');
const sha256 = (/** @type {Uint8Array | string} */ data) =>
  createHash('sha256').update(data).digest('hex');

/** @param {string} text */
export function normalize(text) {
  const entries = new Set();
  for (const line of text.split(/\r?\n/)) {
    const entry = line.toLowerCase();
    if (entry !== '') entries.add(entry);
  }
  return [...entries].sort();
}

/** @param {string[]} entries */
export function pack(entries) {
  const gz = gzipSync(Buffer.from(`${entries.join('\n')}\n`, 'utf8'), { level: 9 });
  // Byte 9 des gzip-Kopfes nennt das Betriebssystem – festschreiben, damit die Datei auf jedem
  // Rechner gleich ausfällt (mtime schreibt Node ohnehin als 0).
  gz[9] = 255;
  return gz;
}

async function main() {
  const { values } = parseArgs({
    options: { check: { type: 'boolean', default: false }, source: { type: 'string' } },
  });

  if (values.check) {
    const gz = readFileSync(OUTPUT);
    const content = gunzipSync(gz);
    const entries = content.toString('utf8').split('\n').filter(Boolean);
    if (sha256(content) !== CONTENT_SHA256) {
      throw new Error(
        `${path.relative(process.cwd(), OUTPUT)}: Inhalt hat SHA-256 ${sha256(content)}, erwartet ${CONTENT_SHA256} – Datei neu erzeugen oder CONTENT_SHA256 anpassen`,
      );
    }
    if (entries.length < MIN_ENTRIES) throw new Error(`nur ${entries.length} Einträge`);
    console.log(`ok: ${entries.length} Einträge, ${gz.length} Bytes gepackt`);
    return;
  }

  /** @type {Buffer} */
  let raw;
  if (values.source) {
    raw = readFileSync(values.source);
  } else {
    const url = `https://raw.githubusercontent.com/danielmiessler/SecLists/${SOURCE.commit}/${SOURCE.path}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    raw = Buffer.from(await response.arrayBuffer());
  }
  if (sha256(raw) !== SOURCE.sha256) {
    throw new Error(`Quelle hat SHA-256 ${sha256(raw)}, erwartet ${SOURCE.sha256}`);
  }

  const entries = normalize(raw.toString('utf8'));
  if (entries.length < MIN_ENTRIES) throw new Error(`nur ${entries.length} Einträge`);
  const gz = pack(entries);
  const contentHash = sha256(`${entries.join('\n')}\n`);
  if (contentHash !== CONTENT_SHA256) {
    console.error(
      `[password-blocklist] Inhalt geändert: CONTENT_SHA256 = '${contentHash}' eintragen`,
    );
  }
  mkdirSync(path.dirname(OUTPUT), { recursive: true });
  writeFileSync(OUTPUT, gz);
  console.log(
    `${path.relative(process.cwd(), OUTPUT)}: ${entries.length} Einträge, ${gz.length} Bytes gepackt`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  try {
    await main();
  } catch (error) {
    console.error(`[password-blocklist] FEHLER: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
