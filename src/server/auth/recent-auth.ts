/**
 * Step-up-Prüfung (Plan B §1.1) – Besitzer AP-B1.
 *
 * Eigene Datei ohne weitere Abhängigkeiten, damit Dienste, die `getAuthContext()` selbst
 * benötigt (TOTP, API-Tokens), sie importieren können, ohne einen Importzyklus über
 * `context.ts` zu bilden. `context.ts` exportiert die Funktion weiterhin.
 */
import { ReauthRequiredError } from '../errors';

/**
 * Step-up (Plan B §1.1, Gesamtplan §3): verlangt, dass die letzte (Re-)Authentifizierung
 * höchstens `maxAgeMinutes` zurückliegt – Pflicht bei Gateway-Änderungen in „Netz bearbeiten“
 * (≤ 15 min) und beim Web-Updater (≤ 5 min). Wirft `ReauthRequiredError`; die Oberfläche
 * öffnet daraufhin den Step-up-Dialog (AP-B3) und wiederholt die Aktion.
 *
 * API-Tokens können nicht re-authentifizieren und scheitern hier immer; Systemakteure
 * (`authMethod = 'system'`) sind ausgenommen.
 */
export function requireRecentAuth(
  subject: { authMethod: string; reauthAt: Date | null },
  maxAgeMinutes: number,
  now: Date = new Date(),
): void {
  if (subject.authMethod === 'system') return;
  if (subject.authMethod === 'api_token' || !subject.reauthAt) {
    throw new ReauthRequiredError(maxAgeMinutes);
  }
  if (now.getTime() - subject.reauthAt.getTime() > maxAgeMinutes * 60_000) {
    throw new ReauthRequiredError(maxAgeMinutes);
  }
}
