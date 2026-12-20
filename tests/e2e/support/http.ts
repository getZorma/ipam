/** Direkte Requests mit der Session einer Seite – für Prüfungen an der Oberfläche vorbei. */
import type { APIResponse, Page } from '@playwright/test';
import { BASE_URL } from './env';

/**
 * REST-Aufruf mit den Cookies von `page`. Schreibende Requests tragen den `Origin` der
 * Anwendung (wie ein `fetch()` der eigenen Seite) – sonst greift der CSRF-Schutz.
 */
export function apiCall(
  page: Page,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  data?: unknown,
  headers: Record<string, string> = {},
): Promise<APIResponse> {
  return page.request.fetch(path, {
    method,
    data,
    headers: { ...(method === 'GET' ? {} : { origin: BASE_URL }), ...headers },
    maxRedirects: 0,
    failOnStatusCode: false,
  });
}

export interface CapturedAction {
  /** Seite, an die der Browser die Action geschickt hat. */
  url: string;
  /** Wert des Headers `Next-Action` (ID der Server Action). */
  actionId: string;
  /** Unveränderter Body des Requests. */
  body: string;
  contentType: string;
}

/**
 * Schneidet die Server-Action-Requests einer Seite mit. Ein Angreifer mit Zugang zum Client-Code
 * kennt IDs und Format ebenso – die Tests spielen die Requests später mit anderen Sessions ab.
 */
export function captureActions(page: Page): CapturedAction[] {
  const captured: CapturedAction[] = [];
  page.on('request', (request) => {
    const actionId = request.headers()['next-action'];
    if (request.method() === 'POST' && actionId) {
      captured.push({
        url: request.url(),
        actionId,
        body: request.postData() ?? '',
        contentType: request.headers()['content-type'] ?? 'text/plain;charset=UTF-8',
      });
    }
  });
  return captured;
}

/** Spielt eine mitgeschnittene Server Action mit der Session von `page` erneut ab. */
export async function replayAction(
  page: Page,
  action: CapturedAction,
  body = action.body,
): Promise<{ status: number; text: string }> {
  const response = await page.request.fetch(action.url, {
    method: 'POST',
    data: body,
    headers: {
      'next-action': action.actionId,
      'content-type': action.contentType,
      accept: 'text/x-component',
      origin: BASE_URL,
    },
    maxRedirects: 0,
    failOnStatusCode: false,
  });
  return { status: response.status(), text: await response.text() };
}
