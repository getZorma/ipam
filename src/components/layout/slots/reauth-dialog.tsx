/**
 * Layout-Slot (AP-00). Besitzer: AP-B3.
 * Step-up-Dialog: fängt `reauth_required` ab, fragt Passwort/TOTP bzw. leitet zu Entra und wiederholt die Aktion.
 * Die Layouts binden diesen Slot fest ein; das zuständige Paket ersetzt nur den Inhalt dieser
 * Datei (Export-Name und Props bleiben), damit Layout und Fachpaket nicht dieselbe Datei ändern.
 */
import { Suspense } from 'react';
import { getActor } from '@/server/authz/actor';
import { logger } from '@/server/log';
import { reauthenticateAction } from './reauth-actions';
import { ReauthDialog } from './reauth-dialog-client';

export async function ReauthDialogSlot() {
  let method: 'password' | 'entra' | null = null;
  try {
    const actor = await getActor();
    if (actor && actor.authMethod !== 'api_token' && actor.authMethod !== 'system') {
      method = actor.authMethod === 'entra' ? 'entra' : 'password';
    }
  } catch (error) {
    // Der Slot darf das Layout nie zerlegen – ohne Dialog greift die Fehlermeldung.
    logger.warn({ err: error instanceof Error ? error.message : error }, 'Reauth-Slot ohne Akteur');
  }
  if (!method) return null;
  return (
    <Suspense fallback={null}>
      <ReauthDialog method={method} action={reauthenticateAction} />
    </Suspense>
  );
}
