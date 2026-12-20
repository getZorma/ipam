/**
 * API-Tokens (Plan B §1.6) – Besitzer AP-B3.
 *
 * - Format `ipam_pat_<tokenId>_<secret>`: `tokenId` 16 Hex-Zeichen (öffentlich, Präfix in der
 *   Liste), `secret` 32 Byte base64url. In der DB steht nur SHA-256 des Secrets (hohe Entropie –
 *   kein langsamer Hash nötig). Der Klartext wird genau einmal zurückgegeben.
 * - An den Benutzer gebunden: Rechte = Schnittmenge aus Token-Scopes und den aktuellen Rechten
 *   des Benutzers (zur Request-Zeit in `can()`); deaktivierter Benutzer bzw. gesperrter Kunde ⇒
 *   Token tot. Token-gesperrte Rechte (`tokenForbidden`) lassen sich nicht als Scope wählen.
 * - Pflicht-Ablauf ≤ 365 Tage, Anlage nur mit Re-Auth ≤ 5 min, Rate-Limit je Token.
 */
import 'server-only';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { audit } from '../audit';
import { can } from '../authz/can';
import { PERMISSIONS, type Permission, matrixRow } from '../authz/permissions';
import type { Actor } from '../authz/types';
import {
  API_TOKEN_MAX_DAYS,
  API_TOKEN_PREFIX,
  type ApiTokenDto,
  type ApiTokenService,
  RATE_LIMITS,
} from '../contracts/auth';
import { LOCALES, type Locale } from '../contracts/users';
import { withTx } from '../db/tx';
import { ForbiddenError, NotFoundError, ValidationError } from '../errors';
import { enforceRateLimit } from '../http/guards';
import {
  type ApiTokenRow,
  findApiTokenByTokenId,
  insertApiToken,
  listApiTokensForUser,
  revokeApiToken,
  touchApiToken,
} from '../repo/auth/api-token-repo';
import { findAuthUserById, isLoginAllowed } from '../repo/auth/identity-repo';
import { readDb } from '../repo/base';
import { requireRecentAuth } from './recent-auth';

const REAUTH_MINUTES = 5;
const TOKEN_PATTERN = /^ipam_pat_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/;

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();

export function toApiTokenDto(row: ApiTokenRow): ApiTokenDto {
  return {
    id: row.id,
    name: row.name,
    prefix: `${API_TOKEN_PREFIX}${row.tokenId}`,
    scopes: row.scopes,
    readOnly: row.readOnly,
    expiresAt: row.expiresAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    lastUsedIp: row.lastUsedIp,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Zerlegt einen Bearer-Wert (mit oder ohne `Bearer `). */
export function parseApiToken(value: string): { tokenId: string; secret: string } | null {
  const match = TOKEN_PATTERN.exec(value.replace(/^Bearer\s+/i, '').trim());
  return match ? { tokenId: match[1]!, secret: match[2]! } : null;
}

function assertSessionActor(actor: Actor): void {
  if (actor.authMethod === 'api_token' || actor.authMethod === 'system') throw new ForbiddenError();
}

function validateScopes(actor: Actor, scopes: readonly string[]): Permission[] {
  const unique = [...new Set(scopes)];
  const issues = unique.flatMap((scope, index) => {
    if (!(PERMISSIONS as readonly string[]).includes(scope)) {
      return [{ path: `scopes.${index}`, code: 'unknown_permission', message: scope }];
    }
    const permission = scope as Permission;
    if (matrixRow(permission).tokenForbidden) {
      return [{ path: `scopes.${index}`, code: 'token_forbidden', message: scope }];
    }
    if (!can(actor, permission)) {
      return [{ path: `scopes.${index}`, code: 'permission_not_held', message: scope }];
    }
    return [];
  });
  if (issues.length) throw new ValidationError(issues);
  return unique as Permission[];
}

export const apiTokenService: ApiTokenService = {
  async list(actor) {
    assertSessionActor(actor);
    return (await listApiTokensForUser(readDb(), actor.userId)).map(toApiTokenDto);
  },

  async create(actor, input) {
    assertSessionActor(actor);
    requireRecentAuth(actor, REAUTH_MINUTES);
    const scopes = validateScopes(actor, input.scopes);
    const days = Math.min(Math.max(1, input.expiresInDays), API_TOKEN_MAX_DAYS);
    const tokenId = randomBytes(8).toString('hex');
    const secret = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + days * 86_400_000);

    const id = await withTx(async (tx) => {
      const newId = await insertApiToken(tx, {
        userId: actor.userId,
        name: input.name.trim(),
        tokenId,
        tokenHash: sha256(secret),
        scopes,
        readOnly: input.readOnly,
        expiresAt,
      });
      await audit.record(tx, actor, {
        action: 'auth.token.created',
        entityType: 'api_token',
        entityId: newId,
        entityLabel: `${API_TOKEN_PREFIX}${tokenId}`,
        customerId: actor.customerId,
        diff: {
          name: input.name.trim(),
          scopes,
          readOnly: input.readOnly,
          expiresAt: expiresAt.toISOString(),
        },
      });
      return newId;
    });
    const row = (await listApiTokensForUser(readDb(), actor.userId)).find((t) => t.id === id)!;
    return { token: `${API_TOKEN_PREFIX}${tokenId}_${secret}`, dto: toApiTokenDto(row) };
  },

  async revoke(actor, id) {
    assertSessionActor(actor);
    await withTx(async (tx) => {
      // Nur eigene Tokens; fremde sind „nicht vorhanden“ (404).
      if (!(await revokeApiToken(tx, id, actor.userId, new Date()))) {
        throw new NotFoundError('api_token');
      }
      await audit.record(tx, actor, {
        action: 'auth.token.revoked',
        entityType: 'api_token',
        entityId: id,
        customerId: actor.customerId,
        diff: { by: 'self' },
      });
    });
  },

  async authenticate(bearerToken, meta) {
    const parsed = parseApiToken(bearerToken);
    if (!parsed) return null;
    const row = await findApiTokenByTokenId(readDb(), parsed.tokenId);
    if (!row) return null;
    const expected = Buffer.from(row.tokenHash);
    const actual = sha256(parsed.secret);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    const now = new Date();
    if (row.revokedAt || row.expiresAt.getTime() <= now.getTime()) return null;

    const user = await findAuthUserById(readDb(), row.userId);
    if (!user || !isLoginAllowed(user)) return null;

    const scopes = row.scopes.filter((s): s is Permission =>
      (PERMISSIONS as readonly string[]).includes(s),
    );
    // Leere Liste hieße „alle Rechte“ – ein Token mit nur noch unbekannten Scopes bleibt tot.
    if (row.scopes.length > 0 && scopes.length === 0) return null;

    await enforceRateLimit(RATE_LIMITS.apiToken, parsed.tokenId);
    await touchApiToken(readDb(), row.id, meta.ip, now);

    const locale: Locale = (LOCALES as readonly string[]).includes(user.locale)
      ? (user.locale as Locale)
      : 'de';
    return {
      userId: user.id,
      userType: user.type,
      customerId: user.customerId,
      displayName: user.displayName,
      locale,
      authMethod: 'api_token',
      sessionId: null,
      mfa: false,
      reauthAt: null,
      tokenScopes: scopes,
      readOnlyToken: row.readOnly,
      requestId: meta.requestId,
      ip: meta.ip,
    };
  },
};
