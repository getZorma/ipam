/**
 * Brücke zum Step-up-Dialog (Slot `reauth-dialog.tsx`, AP-B3).
 *
 * Protokoll: Bei `reauth_required` löst die Oberfläche auf `window` das Ereignis
 * {@link REAUTH_EVENT} aus. Der Dialog meldet sich mit `detail.claim()` (synchron) als
 * Empfänger und ruft nach der Anmeldung `detail.resolve(true)` (bzw. `false` bei Abbruch).
 * Ohne Empfänger gilt die Anfrage sofort als abgelehnt – dann zeigt die Oberfläche nur den
 * Fehlertext. Nach `true` wiederholt der `useActionRunner` die Aktion einmal.
 */
export const REAUTH_EVENT = 'ipam:reauth-required';

export interface ReauthRequestDetail {
  /** Höchstalter der Anmeldung in Minuten (aus `details.maxAgeMinutes`). */
  maxAgeMinutes: number | null;
  claim: () => void;
  resolve: (ok: boolean) => void;
}

export function requestReauth(maxAgeMinutes: number | null): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let claimed = false;
    const detail: ReauthRequestDetail = {
      maxAgeMinutes,
      claim: () => {
        claimed = true;
      },
      resolve,
    };
    window.dispatchEvent(new CustomEvent<ReauthRequestDetail>(REAUTH_EVENT, { detail }));
    if (!claimed) resolve(false);
  });
}
