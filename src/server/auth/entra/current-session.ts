/**
 * Session und Akteur des aktuellen Requests – für Step-up und Kontoverknüpfung im Callback.
 * Eigene Datei, damit Tests sie gezielt ersetzen können.
 */
import 'server-only';
import { getActor } from '../../authz/actor';
import type { Actor } from '../../authz/types';
import { getAuthContext } from '../context';

export interface CurrentSession {
  userId: number;
  sessionId: number | null;
  authMethod: string;
  actor: Actor;
}

export async function currentSession(): Promise<CurrentSession | null> {
  const context = await getAuthContext();
  if (!context || context.authMethod === 'api_token') return null;
  const actor = await getActor();
  if (!actor) return null;
  return {
    userId: context.userId,
    sessionId: context.sessionId,
    authMethod: context.authMethod,
    actor,
  };
}
