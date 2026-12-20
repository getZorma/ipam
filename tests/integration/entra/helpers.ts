/**
 * Hilfen für die Entra-Integrationstests: steuern den Mock-OIDC-Server aus
 * `deploy/compose.dev.yml` (navikt/mock-oauth2-server) ohne Browser.
 *
 * Der Mock zeigt unter `/authorize` ein Formular; ein POST mit `username` und `claims` (JSON)
 * liefert den Redirect mit `code` und `state`. Die Claims überschreiben die Vorgaben aus
 * `deploy/dev/mock-oidc.json` – so lassen sich `tid`, `oid`, `roles` … je Test setzen.
 */
import { eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { auditLog } from '@/server/db/schema';

export const MOCK_ISSUER = process.env.TEST_ENTRA_ISSUER ?? 'http://127.0.0.1:8090/entra';
export const TENANT_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
export const CLIENT_ID = 'cccccccc-0000-4000-8000-000000000002';

/** Mock-IdP „meldet“ den Benutzer an und liefert die Callback-Parameter. */
export async function loginAtMock(
  redirectUrl: string,
  claims: Record<string, unknown>,
): Promise<URLSearchParams> {
  const body = new URLSearchParams({
    username: String(claims.oid ?? 'user'),
    claims: JSON.stringify({ tid: TENANT_ID, aud: CLIENT_ID, ...claims }),
  });
  const response = await fetch(redirectUrl, { method: 'POST', body, redirect: 'manual' });
  const location = response.headers.get('location');
  if (!location) throw new Error(`Mock-OIDC: kein Redirect (Status ${response.status})`);
  return new URL(location).searchParams;
}

export async function mockIsReachable(): Promise<boolean> {
  try {
    const response = await fetch(`${MOCK_ISSUER}/.well-known/openid-configuration`);
    return response.ok;
  } catch {
    return false;
  }
}

export async function auditActions(action: string) {
  return getDb().select().from(auditLog).where(eq(auditLog.action, action));
}

export const meta = { ip: '192.0.2.50', userAgent: 'vitest', requestId: 'entra-test-0001' };
