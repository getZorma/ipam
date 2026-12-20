// @ts-check
/**
 * Sperrliste häufiger Passwörter (Plan B §1.3): die 100 000 häufigsten Passwörter aus SecLists
 * (MIT, siehe THIRD_PARTY_NOTICES.md), gepackt unter `scripts/data/password-blocklist.txt.gz`.
 * Erzeugt von `scripts/ci/build-password-blocklist.mjs`.
 *
 * Gemeinsam für die App (`src/server/auth/password-blocklist.ts`) und `scripts/create-admin.mjs`
 * – deshalb ohne Abhängigkeiten und ohne Build lauffähig. Die Liste wird beim ersten Zugriff
 * entpackt (rund 10 ms, etwa 800 KiB Text) und als `Set` im Prozess gehalten; ein Lookup kostet
 * danach eine Hash-Abfrage.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

/** Pfad der gebündelten Liste relativ zum Anwendungsverzeichnis (Repository bzw. `/app`). */
export const PASSWORD_BLOCKLIST_RELATIVE_PATH = 'scripts/data/password-blocklist.txt.gz';

/** Ein Wortstamm zählt erst ab dieser Länge … */
export const MIN_STEM_LENGTH = 4;
/** … und nur, wenn höchstens so viele Ziffern/Sonderzeichen davor und dahinter stehen. */
export const MAX_DECORATION_LENGTH = 8;

/** @type {Map<string, ReadonlySet<string>>} */
const cache = new Map();

/** Pfad neben diesem Modul – gilt, wenn das Skript direkt mit Node läuft (kein Bundle). */
export function defaultPasswordBlocklistPath() {
  return path.resolve(import.meta.dirname, '..', 'data', 'password-blocklist.txt.gz');
}

/**
 * Lädt die Liste (einmal je Prozess und Datei). Wirft, wenn die Datei fehlt oder beschädigt ist.
 * @param {string} [file]
 * @returns {ReadonlySet<string>}
 */
export function loadPasswordBlocklist(file = defaultPasswordBlocklistPath()) {
  const cached = cache.get(file);
  if (cached) return cached;
  const text = gunzipSync(readFileSync(file)).toString('utf8');
  const entries = new Set(text.split('\n'));
  entries.delete('');
  cache.set(file, entries);
  return entries;
}

/** Stamm ohne voran- und nachgestellte Ziffern und Sonderzeichen (`sommer` aus `Sommer2024!`). */
const stem = (/** @type {string} */ value) => value.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');

/**
 * Steht das Passwort auf der Liste – unabhängig von Groß-/Kleinschreibung, auch als häufiges
 * Passwort mit angehängten oder vorangestellten Ziffern/Sonderzeichen (`jennifer1234!`)?
 *
 * Die zweite Regel greift nur für Stämme ab {@link MIN_STEM_LENGTH} Zeichen und Anhängsel bis
 * {@link MAX_DECORATION_LENGTH} Zeichen: Ein langes Zufallspasswort, das zufällig mit einem
 * kurzen Listeneintrag beginnt, bleibt erlaubt.
 *
 * @param {string} password
 * @param {ReadonlySet<string>} list
 */
export function isCommonPassword(password, list) {
  const lower = password.toLowerCase();
  if (list.has(lower)) return true;
  const core = stem(lower);
  return (
    core !== lower &&
    core.length >= MIN_STEM_LENGTH &&
    lower.length - core.length <= MAX_DECORATION_LENGTH &&
    list.has(core)
  );
}
