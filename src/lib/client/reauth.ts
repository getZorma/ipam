/**
 * Brücke zwischen `useServerAction()` und dem Step-up-Dialog (Layout-Slot `reauth-dialog`, AP-B3).
 *
 * Liefert eine Server Action `reauth_required` (Plan B §1.5), fragt `useServerAction()` über
 * {@link requestReauth} nach einer frischen Anmeldung. Der Dialog meldet sich mit
 * {@link registerReauthHandler} an, fragt Passwort/TOTP bzw. leitet zu Entra und beantwortet den
 * Aufruf mit `true` (erfolgreich bestätigt) oder `false` (abgebrochen). Danach wiederholt der Hook
 * die Aktion genau einmal. Ist kein Dialog registriert, ergibt die Anfrage sofort `false`.
 *
 * Reines Browser-Modul ohne React-Abhängigkeit (testbar ohne DOM).
 */

export interface ReauthRequest {
  /** Höchstalter der letzten Authentifizierung in Minuten (`details.maxAgeMinutes`). */
  maxAgeMinutes?: number;
}

export type ReauthHandler = (request: ReauthRequest) => Promise<boolean>;

let handler: ReauthHandler | null = null;

/** Meldet den Step-up-Dialog an; der Rückgabewert hebt die Anmeldung wieder auf. */
export function registerReauthHandler(next: ReauthHandler): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}

/** Gibt es einen Dialog, der die Anfrage beantworten kann? */
export function hasReauthHandler(): boolean {
  return handler !== null;
}

/** Fordert eine erneute Anmeldung an. `false`, wenn abgebrochen oder kein Dialog vorhanden. */
export async function requestReauth(request: ReauthRequest = {}): Promise<boolean> {
  if (!handler) return false;
  try {
    return await handler(request);
  } catch {
    return false;
  }
}
