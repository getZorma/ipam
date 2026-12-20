/**
 * Zusammenspiel von AP-B1 mit den echten Diensten aus AP-B3 (ohne Ersatzdienste):
 * TOTP beim Login, erzwungenes 2FA mit eingeschränkter Session, API-Tokens über
 * `Authorization: Bearer` samt Rate-Limit (429).
 */
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { generate } from 'otplib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { apiTokenService } from '@/server/auth/api-token-service';
import { authenticateRequest, getAuthContext, resetMfaPolicyCache } from '@/server/auth/context';
import { loginService } from '@/server/auth/login-service';
import { passwordService } from '@/server/auth/password-service';
import { sessionCookieName, sessionService } from '@/server/auth/session-service';
import { totpService } from '@/server/auth/totp-service';
import { getActor, isMfaSetupPending, loadActor } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { RATE_LIMITS } from '@/server/contracts/auth';
import { getDb } from '@/server/db/client';
import { apiTokens, customers, rateLimitBuckets } from '@/server/db/schema';
import { RateLimitedError } from '@/server/errors';
import { authedAction, withApi } from '@/server/http/wrappers';
import { resetSystemStateCache, systemStateService } from '@/server/services/system-state';
import { assignRole, createCustomer } from '@tests/factories';
import {
  PASSWORD,
  clearRateLimits,
  createLoginUser,
  meta,
  requestScope,
  resetRequestScope,
} from './support';

vi.mock('next/headers', async () => (await import('./support')).nextHeadersMock());

process.env.APP_ENCRYPTION_KEY ??= 'test-only-encryption-key-0123456789abcdef';

const cookie = () => requestScope.jar.value(sessionCookieName());
const login = (email: string, password = PASSWORD) =>
  loginService.loginWithPassword({ email, password }, meta());
const none = { authorization: null, sessionToken: null, devActor: null };

/** Actor der aktuellen Session (wie in einem Request). */
async function currentActor() {
  const context = await authenticateRequest({ ...none, sessionToken: cookie() ?? null }, meta());
  return context ? loadActor(context) : null;
}

/** Richtet TOTP für die aktuelle Session ein und liefert das Secret. */
async function setupTotp(): Promise<{ secret: string; recoveryCodes: string[] }> {
  const actor = (await currentActor())!;
  const { secret } = await totpService.beginSetup(actor);
  const { recoveryCodes } = await totpService.confirmSetup(actor, await generate({ secret }));
  return { secret, recoveryCodes };
}

/** Code des nächsten Zeitschritts – der aktuelle ist durch die Einrichtung verbraucht (Replay-Schutz). */
const nextCode = (secret: string) =>
  generate({ secret, epoch: Math.floor(Date.now() / 1000) + 30 });

beforeEach(async () => {
  resetRequestScope();
  resetMfaPolicyCache();
  resetSystemStateCache();
  await clearRateLimits();
  vi.restoreAllMocks();
  // Argon2 ist hier nicht Gegenstand – schneller Vergleich.
  vi.spyOn(passwordService, 'verify').mockImplementation(
    async (hash, password) => hash !== null && password === PASSWORD,
  );
});

describe('Login mit echtem TOTP (AP-B3)', () => {
  it('nach der Einrichtung verlangt der Login den Code; Recovery-Codes gelten einmal', async () => {
    const user = await createLoginUser({ email: 'totp@example.test' });
    await assignRole(user.id, 'operator');
    expect((await login('totp@example.test')).status).toBe('ok');
    const { secret, recoveryCodes } = await setupTotp();
    expect(recoveryCodes).toHaveLength(10);
    await loginService.logout(meta());

    expect(await login('totp@example.test')).toEqual({ status: 'mfa_required' });
    expect(await currentActor()).toBeNull();
    expect(await loginService.verifySecondFactor({ code: '000000' }, meta())).toEqual({
      status: 'failed',
    });
    expect(await loginService.verifySecondFactor({ code: await nextCode(secret) }, meta())).toEqual(
      { status: 'ok', redirectTo: '/' },
    );
    const actor = (await currentActor())!;
    expect(actor.mfa).toBe(true);
    expect(can(actor, 'address.write')).toBe(true);

    // Recovery-Code statt TOTP – genau einmal.
    await loginService.logout(meta());
    await login('totp@example.test');
    expect(
      (await loginService.verifySecondFactor({ code: recoveryCodes[0]! }, meta())).status,
    ).toBe('ok');
    await loginService.logout(meta());
    await login('totp@example.test');
    expect(await loginService.verifySecondFactor({ code: recoveryCodes[0]! }, meta())).toEqual({
      status: 'failed',
    });
  });

  it('Re-Authentifizierung verlangt Passwort und Code', async () => {
    await createLoginUser({ email: 'totp-reauth@example.test' });
    await login('totp-reauth@example.test');
    const { secret } = await setupTotp();
    requestScope.jar.set(sessionCookieName(), cookie()!);
    const actor = (await getActor())!;
    expect(await loginService.reauthenticate(actor, { password: PASSWORD }, meta())).toEqual({
      ok: false,
    });
    expect(
      await loginService.reauthenticate(
        actor,
        { password: PASSWORD, code: await nextCode(secret) },
        meta(),
      ),
    ).toEqual({ ok: true });
  });
});

describe('Erzwungenes 2FA: Session bis zur Einrichtung beschränkt', () => {
  const probe = withApi({ permission: 'prefix.read' }, async () => ({ ok: true }));
  const anyAction = authedAction({ permission: null, input: z.strictObject({}) }, async () => 'ok');
  const setupAction = authedAction(
    { permission: null, input: z.strictObject({}), allowDuringMfaSetup: true },
    async ({ actor }) => (await totpService.beginSetup(actor)).secret,
  );
  const callProbe = async () => {
    const response = await probe(new NextRequest('http://localhost:3000/api/v1/prefixes'), {
      params: Promise.resolve({}),
    });
    return { status: response.status, body: (await response.json()) as { code?: string } };
  };

  it('Kunde mit require_2fa: Login ⇒ mfa_setup_required; nur die Einrichtung ist möglich', async () => {
    const customer = await createCustomer({ require2fa: true });
    const user = await createLoginUser({
      email: 'pflicht-kunde@example.test',
      customerId: customer.id,
    });
    await assignRole(user.id, 'customer_admin', { customerId: customer.id });

    expect(await login('pflicht-kunde@example.test')).toEqual({ status: 'mfa_setup_required' });
    // Angemeldet, aber eingeschränkt: keine Rollen, API und Actions antworten mit mfa_required.
    const restricted = (await getActor())!;
    expect(isMfaSetupPending(restricted)).toBe(true);
    expect(restricted.grants).toEqual([]);
    expect(await callProbe()).toMatchObject({ status: 401, body: { code: 'mfa_required' } });
    expect(await anyAction({})).toMatchObject({ ok: false, error: { code: 'mfa_required' } });

    // Die Einrichtung selbst läuft.
    const begun = await setupAction({});
    expect(begun.ok).toBe(true);
    if (!begun.ok) throw new Error('unreachable');
    await totpService.confirmSetup(restricted, await generate({ secret: begun.data }));

    // Danach ist dieselbe Session vollwertig.
    const actor = (await authenticateRequest({ ...none, sessionToken: cookie()! }, meta()))!;
    const loaded = await loadActor(actor);
    expect(loaded.grants).toHaveLength(1);
    expect(can(loaded, 'address.write', { customerId: customer.id })).toBe(true);
  });

  it('Betreiber-Richtlinie requireStaff2fa greift für bestehende Sessions (spätestens nach 10 s)', async () => {
    const user = await createLoginUser({ email: 'pflicht-staff@example.test' });
    await assignRole(user.id, 'superadmin');
    expect((await login('pflicht-staff@example.test')).status).toBe('ok');
    expect((await callProbe()).status).not.toBe(401);

    await systemStateService.set('auth_policy', { requireStaff2fa: true }, null);
    resetMfaPolicyCache();
    try {
      expect(await callProbe()).toMatchObject({ status: 401, body: { code: 'mfa_required' } });
      // Kundenkonten sind von der Betreiber-Richtlinie nicht betroffen.
      const customer = await createCustomer();
      await createLoginUser({ email: 'kunde-ohne-pflicht@example.test', customerId: customer.id });
      resetRequestScope();
      expect(await login('kunde-ohne-pflicht@example.test')).toEqual({
        status: 'ok',
        redirectTo: '/portal',
      });
    } finally {
      await systemStateService.set('auth_policy', { requireStaff2fa: false }, null);
      resetMfaPolicyCache();
    }
  });

  it('wird die Pflicht aufgehoben, ist die Session wieder frei', async () => {
    const customer = await createCustomer({ require2fa: true });
    const user = await createLoginUser({
      email: 'pflicht-weg@example.test',
      customerId: customer.id,
    });
    await assignRole(user.id, 'customer_user', { customerId: customer.id });
    await login('pflicht-weg@example.test');
    expect((await callProbe()).status).toBe(401);
    await getDb().update(customers).set({ require2fa: false }).where(eq(customers.id, customer.id));
    resetMfaPolicyCache();
    expect((await callProbe()).status).not.toBe(401);
  });
});

describe('API-Tokens (AP-B3) über Authorization: Bearer', () => {
  async function tokenFor(email: string, input: { scopes?: string[]; readOnly?: boolean } = {}) {
    const user = await createLoginUser({ email });
    await assignRole(user.id, 'netadmin');
    await login(email);
    const actor = (await currentActor())!;
    const created = await apiTokenService.create(actor, {
      name: 'CI',
      scopes: input.scopes ?? [],
      readOnly: input.readOnly ?? false,
      expiresInDays: 30,
    });
    resetRequestScope();
    return { user, token: created.token, id: created.dto.id };
  }

  it('gültiges Token ⇒ Akteur mit Schnittmenge der Rechte; Cookie wird nicht gebraucht', async () => {
    const { user, token } = await tokenFor('token@example.test', {
      scopes: ['prefix.read'],
      readOnly: true,
    });
    expect(token).toMatch(/^ipam_pat_[^_]+_.+/);
    const context = (await authenticateRequest(
      { ...none, authorization: `Bearer ${token}` },
      meta(),
    ))!;
    expect(context).toMatchObject({
      userId: user.id,
      authMethod: 'api_token',
      sessionId: null,
      readOnlyToken: true,
    });
    const actor = await loadActor(context);
    expect(can(actor, 'prefix.read')).toBe(true);
    expect(can(actor, 'prefix.write')).toBe(false);
    expect(can(actor, 'address.read')).toBe(false);

    // Über `next/headers`, wie in einem echten Request.
    requestScope.headers = new Headers({ authorization: `Bearer ${token}` });
    expect((await getAuthContext())?.authMethod).toBe('api_token');
  });

  it('falsches, widerrufenes oder abgelaufenes Token: nicht angemeldet – auch mit gültigem Cookie', async () => {
    const { token, id, user } = await tokenFor('token-tot@example.test');
    const session = await sessionService.create({
      userId: user.id,
      authMethod: 'password',
      stage: 'active',
      ip: null,
      userAgent: null,
    });
    const auth = (authorization: string) =>
      authenticateRequest({ ...none, authorization, sessionToken: session.token }, meta());

    expect(await auth(`Bearer ${token}`)).not.toBeNull();
    expect(await auth(`Bearer ${token.slice(0, -2)}xx`)).toBeNull();
    await getDb()
      .update(apiTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(apiTokens.id, id));
    expect(await auth(`Bearer ${token}`)).toBeNull();
    await getDb()
      .update(apiTokens)
      .set({ expiresAt: new Date(Date.now() + 3_600_000), revokedAt: new Date() })
      .where(eq(apiTokens.id, id));
    expect(await auth(`Bearer ${token}`)).toBeNull();
  });

  it('Rate-Limit des Tokens wird als 429 mit Retry-After durchgereicht', async () => {
    const { token } = await tokenFor('token-limit@example.test');
    const route = withApi({ permission: 'prefix.read' }, async () => ({ ok: true }));
    const call = () => {
      requestScope.headers = new Headers({ authorization: `Bearer ${token}` });
      return route(
        new NextRequest('http://localhost:3000/api/v1/prefixes', {
          headers: { authorization: `Bearer ${token}` },
        }),
        { params: Promise.resolve({}) },
      );
    };
    expect((await call()).status).toBe(200);

    // Kontingent des Tokens ausschöpfen (600 Requests/min) – direkt im Bucket.
    await getDb().update(rateLimitBuckets).set({ count: RATE_LIMITS.apiToken.limit });
    const limited = await call();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await limited.json()).code).toBe('rate_limited');
    await expect(
      authenticateRequest({ ...none, authorization: `Bearer ${token}` }, meta()),
    ).rejects.toBeInstanceOf(RateLimitedError);
  });

  it('Tokens erreichen keine Server Actions und keine session-only-Endpunkte', async () => {
    const { token } = await tokenFor('token-actions@example.test');
    requestScope.headers = new Headers({ authorization: `Bearer ${token}` });
    const action = authedAction({ permission: null, input: z.strictObject({}) }, async () => 'ok');
    expect(await action({})).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const sessionOnly = withApi({ permission: 'prefix.read', allowToken: false }, async () => 1);
    const response = await sessionOnly(
      new NextRequest('http://localhost:3000/api/v1/x', {
        headers: { authorization: `Bearer ${token}` },
      }),
      { params: Promise.resolve({}) },
    );
    expect((await response.json()).code).toBe('token_scope_insufficient');
  });
});
