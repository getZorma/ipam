/**
 * Gebündelte Sperrliste der 100 000 häufigsten Passwörter (Plan B §1.3) – Besitzer AP-B1/AP-17.
 *
 * Die Liste liegt gepackt unter `scripts/data/password-blocklist.txt.gz` (Quelle und Lizenz:
 * THIRD_PARTY_NOTICES.md) und damit im App-Image, weil `scripts/` dort vollständig enthalten ist
 * (`outputFileTracingIncludes` und `deploy/docker/app.Dockerfile`). Laden und Vergleich teilt
 * sich die App mit `scripts/create-admin.mjs` über `scripts/lib/password-blocklist.mjs`.
 *
 * Geladen wird beim ersten Zugriff, einmal je Prozess. Fehlt die Datei (defektes Paket), gilt
 * weiter die eingebaute Liste aus `password-service.ts` samt Mustererkennung; der Fehler wird
 * einmal protokolliert – Einladungen und Passwortwechsel bleiben möglich.
 */
import 'server-only';
import path from 'node:path';
import {
  MAX_DECORATION_LENGTH,
  MIN_STEM_LENGTH,
  PASSWORD_BLOCKLIST_RELATIVE_PATH,
  isCommonPassword as matchesList,
  loadPasswordBlocklist,
} from '../../../scripts/lib/password-blocklist.mjs';
import { logger } from '../log';

export { MAX_DECORATION_LENGTH, MIN_STEM_LENGTH };

let list: ReadonlySet<string> | null | undefined;

/** Pfad der Liste: `IPAM_PASSWORD_BLOCKLIST_FILE` oder relativ zum Arbeitsverzeichnis der App. */
export function passwordBlocklistFile(): string {
  return (
    process.env.IPAM_PASSWORD_BLOCKLIST_FILE ??
    path.join(process.cwd(), PASSWORD_BLOCKLIST_RELATIVE_PATH)
  );
}

/** Die Liste (kleingeschrieben) oder `null`, wenn sie nicht geladen werden kann. */
export function commonPasswords(): ReadonlySet<string> | null {
  if (list !== undefined) return list;
  const file = passwordBlocklistFile();
  try {
    list = loadPasswordBlocklist(file);
  } catch (error) {
    list = null;
    logger.error(
      { err: error, file },
      'Sperrliste häufiger Passwörter nicht ladbar – es gilt nur die eingebaute Liste',
    );
  }
  return list;
}

/** Nur für Tests: Liste beim nächsten Zugriff neu laden. */
export function resetPasswordBlocklistCache(): void {
  list = undefined;
}

/**
 * Steht `password` auf der Liste – auch mit angehängten/vorangestellten Ziffern und
 * Sonderzeichen (Regeln: `isCommonPassword` im gemeinsamen Modul)?
 */
export function isCommonPassword(password: string): boolean {
  const entries = commonPasswords();
  return entries !== null && matchesList(password, entries);
}

/** Exakter Treffer eines bereits kleingeschriebenen Kandidaten (z. B. Stamm ohne Leetspeak). */
export function isCommonPasswordExact(candidate: string): boolean {
  return commonPasswords()?.has(candidate) ?? false;
}
