/**
 * OIDC-Client für Entra ID (openid-client v6): Discovery, Auth-Code-Flow mit PKCE.
 *
 * Nur der eigene Tenant: Issuer fest `https://login.microsoftonline.com/<tenantId>/v2.0`
 * (in Entwicklung/Test `ENTRA_ISSUER_OVERRIDE`, z. B. der Mock aus `deploy/compose.dev.yml`).
 * openid-client prüft Signatur (JWKS), `iss`, `aud`, `exp`, `nonce`, `state` und PKCE.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import * as oidc from 'openid-client';
import { getEnv } from '../../config/env';

export function entraIssuer(tenantId: string): string {
  return getEnv().ENTRA_ISSUER_OVERRIDE ?? `https://login.microsoftonline.com/${tenantId}/v2.0`;
}

export function entraRedirectUri(): string {
  return new URL('/api/auth/entra/callback', getEnv().BASE_URL).toString();
}

interface CachedConfig {
  key: string;
  config: oidc.Configuration;
  expires: number;
}

const CONFIG_TTL_MS = 60 * 60 * 1000;
let cached: CachedConfig | undefined;

/** Verwirft die zwischengespeicherte Discovery (nach Konfigurationsänderung). */
export function resetOidcConfigCache(): void {
  cached = undefined;
}

export async function getOidcConfiguration(input: {
  tenantId: string;
  clientId: string;
  clientSecret: string;
}): Promise<oidc.Configuration> {
  const issuer = entraIssuer(input.tenantId);
  const key = createHash('sha256')
    .update(`${issuer}\n${input.clientId}\n${input.clientSecret}`)
    .digest('base64url');
  const now = Date.now();
  if (cached && cached.key === key && cached.expires > now) return cached.config;

  const issuerUrl = new URL(issuer);
  const config = await oidc.discovery(
    issuerUrl,
    input.clientId,
    input.clientSecret,
    oidc.ClientSecretPost(input.clientSecret),
    {
      // Nur für den Mock in Entwicklung/Test (http); Entra selbst ist immer https.
      execute: issuerUrl.protocol === 'http:' ? [oidc.allowInsecureRequests] : [],
      timeout: 10,
    },
  );
  config.timeout = 10;
  cached = { key, config, expires: now + CONFIG_TTL_MS };
  return config;
}

export { oidc };
