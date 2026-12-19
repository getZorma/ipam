'use client';
/**
 * Step-up im Client (Besitzer: AP-B3). Server Actions mit `recentAuthMinutes` bzw. Services mit
 * `requireRecentAuth()` antworten mit `reauth_required`. {@link withReauth} öffnet dann den
 * Step-up-Dialog (`ReauthDialogSlot`, in jedem App-Layout eingebunden) und wiederholt die
 * Aktion nach erfolgreicher Bestätigung genau einmal.
 *
 *   const result = await withReauth(() => saveProviderAction(values));
 */
import type { ActionResult } from '@/server/contracts/problem';

export const REAUTH_EVENT = 'ipam:reauth-required';

export interface ReauthRequestDetail {
  /** Vom Dialog auf `true` gesetzt – sonst ist kein Dialog eingebunden. */
  handled: boolean;
  resolve: (confirmed: boolean) => void;
}

/** Öffnet den Step-up-Dialog; `true`, wenn sich der Benutzer erneut angemeldet hat. */
export function requestReauth(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const detail: ReauthRequestDetail = { handled: false, resolve };
    window.dispatchEvent(new CustomEvent<ReauthRequestDetail>(REAUTH_EVENT, { detail }));
    if (!detail.handled) resolve(false);
  });
}

export function isReauthRequired<T>(result: ActionResult<T>): boolean {
  return !result.ok && result.error.code === 'reauth_required';
}

/** Führt die Aktion aus; bei `reauth_required` Step-up-Dialog und ein zweiter Versuch. */
export async function withReauth<T>(
  action: () => Promise<ActionResult<T>>,
): Promise<ActionResult<T>> {
  const first = await action();
  if (!isReauthRequired(first)) return first;
  if (!(await requestReauth())) return first;
  return action();
}
