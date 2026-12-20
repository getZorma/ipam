/**
 * Auth-Kontext (AP-B1): Session-Cookie, Bearer-Token, Dev-Attrappe als Rückfall.
 * Den Aufbau des Actors aus `role_assignments` prüft tests/integration/authz/load-actor.test.ts.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authenticateRequest,
  getAuthContext,
  requireAuthContext,
  requiresMfaSetup,
  resetMfaPolicyCache,
} from '@/server/auth/context';
import { sessionCookieName, sessionService } from '@/server/auth/session-service';
import { getActor, isMfaSetupPending, loadActor, requireActor } from '@/server/authz/actor';
import { can } from '@/server/authz/can';
import { visibilityFor } from '@/server/authz/visibility';
import { resetEnvCache } from '@/server/config/env';
import type { AuthContext } from '@/server/contracts/auth';
import { getDb } from '@/server/db/client';
import { customers, sessions, users } from '@/server/db/schema';
import { UnauthenticatedError } from '@/server/errors';
import { assignRole, createCustomer, createUser } from '@tests/factories';
import {
  apiTokenMock,
  meta,
  requestScope,
  resetRequestScope,
  resetServiceMocks,
  totpMock,
} from './support';

vi.mock('next/headers', async () => (await import('./support')).nextHeadersMock());
vi.mock('@/server/auth/api-token-service', async () =>
  (await import('./support')).apiTokenServiceModule(),
);
vi.mock('@/server/auth/totp-service', async () => (await import('./support')).totpServiceModule());

const base = {
  authMethod: 'password',
  stage: 'active',
  ip: '203.0.113.7',
  userAgent: 'vitest',
} as const;
const none = { authorization: null, sessionToken: null, devActor: null };

function setEnv(values: Record<string, string>) {
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
  resetEnvCache();
}

beforeEach(() => {
  resetRequestScope();
  resetServiceMocks();
  resetMfaPolicyCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe('Session-Cookie', () => {
  it('gültige Session ⇒ Auth-Kontext mit Benutzer, Methode, 2FA und Re-Auth-Zeitpunkt', async () => {
    const customer = await createCustomer();
    const user = await createUser({
      customerId: customer.id,
      displayName: 'Erika Muster',
      locale: 'en',
    });
    const { token, session } = await sessionService.create({ ...base, userId: user.id });
    const requestMeta = meta('198.51.100.4');

    const context = await authenticateRequest({ ...none, sessionToken: token }, requestMeta);
    expect(context).toEqual({
      userId: user.id,
      userType: 'customer',
      customerId: customer.id,
      displayName: 'Erika Muster',
      locale: 'en',
      authMethod: 'password',
      sessionId: session.id,
      mfa: false,
      reauthAt: session.reauthAt,
      tokenScopes: null,
      readOnlyToken: false,
      requestId: requestMeta.requestId,
      ip: '198.51.100.4',
    });
    expect(context).not.toHaveProperty('devGrants');
  });

  it('ohne Cookie, mit unbekanntem oder halbfertigem (mfa_pending) Token: nicht angemeldet', async () => {
    const user = await createUser();
    const pending = await sessionService.create({ ...base, stage: 'mfa_pending', userId: user.id });
    expect(await authenticateRequest(none, meta())).toBeNull();
    expect(await authenticateRequest({ ...none, sessionToken: 'x'.repeat(43) }, meta())).toBeNull();
    expect(await authenticateRequest({ ...none, sessionToken: pending.token }, meta())).toBeNull();
    // Nach dem zweiten Faktor zählt die Session – mit `mfa: true`.
    await sessionService.completeMfa(pending.session.id);
    expect(
      await authenticateRequest({ ...none, sessionToken: pending.token }, meta()),
    ).toMatchObject({
      userId: user.id,
      mfa: true,
    });
  });

  it('deaktivierter Benutzer / gesperrter Kunde / abgelaufene Session: nicht angemeldet', async () => {
    const customer = await createCustomer();
    const user = await createUser({ customerId: customer.id });
    const { token, session } = await sessionService.create({ ...base, userId: user.id });
    const authenticated = async () =>
      (await authenticateRequest({ ...none, sessionToken: token }, meta())) !== null;
    expect(await authenticated()).toBe(true);

    await getDb()
      .update(customers)
      .set({ status: 'suspended' })
      .where(eq(customers.id, customer.id));
    expect(await authenticated()).toBe(false);

    await getDb().update(customers).set({ status: 'active' }).where(eq(customers.id, customer.id));
    const again = await sessionService.create({ ...base, userId: user.id });
    await getDb().update(users).set({ status: 'disabled' }).where(eq(users.id, user.id));
    expect(await authenticateRequest({ ...none, sessionToken: again.token }, meta())).toBeNull();

    await getDb().update(users).set({ status: 'active' }).where(eq(users.id, user.id));
    const third = await sessionService.create({ ...base, userId: user.id });
    await getDb()
      .update(sessions)
      .set({ absoluteExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.id, third.session.id));
    expect(await authenticateRequest({ ...none, sessionToken: third.token }, meta())).toBeNull();
    void session;
  });

  it('getAuthContext liest Cookie und Header des Requests', async () => {
    const user = await createUser({ displayName: 'Cookie Test' });
    const { token } = await sessionService.create({ ...base, userId: user.id });
    expect(await getAuthContext()).toBeNull();
    await expect(requireAuthContext()).rejects.toBeInstanceOf(UnauthenticatedError);
    await expect(requireActor()).rejects.toBeInstanceOf(UnauthenticatedError);

    requestScope.jar.set(sessionCookieName(), token);
    requestScope.headers = new Headers({
      'x-forwarded-for': '203.0.113.99',
      'x-request-id': 'req-abcdef12',
    });
    expect(await getAuthContext()).toMatchObject({
      userId: user.id,
      displayName: 'Cookie Test',
      ip: '203.0.113.99',
      requestId: 'req-abcdef12',
    });
    expect((await getActor())?.userId).toBe(user.id);
  });
});

describe('Bearer-Token (apiTokenService aus AP-B3)', () => {
  const tokenContext = (userId: number): AuthContext => ({
    userId,
    userType: 'staff',
    customerId: null,
    displayName: 'Token',
    locale: 'de',
    authMethod: 'api_token',
    sessionId: null,
    mfa: false,
    reauthAt: null,
    tokenScopes: ['prefix.read'],
    readOnlyToken: true,
    requestId: 'r',
    ip: null,
  });

  it('gültiges Token ⇒ Kontext des Tokens', async () => {
    const user = await createUser();
    await assignRole(user.id, 'netadmin');
    apiTokenMock.authenticate.mockResolvedValue(tokenContext(user.id));
    const requestMeta = meta();
    const context = await authenticateRequest(
      { ...none, authorization: 'Bearer ipam_pat_abc_secret' },
      requestMeta,
    );
    expect(apiTokenMock.authenticate).toHaveBeenCalledWith('ipam_pat_abc_secret', requestMeta);
    expect(context).toMatchObject({
      authMethod: 'api_token',
      sessionId: null,
      readOnlyToken: true,
    });

    const actor = await loadActor(context!);
    expect(actor.authMethod).toBe('api_token');
    // Schnittmenge: Netzadmin dürfte schreiben, das Token nur `prefix.read`.
    expect(can(actor, 'prefix.read')).toBe(true);
    expect(can(actor, 'prefix.write')).toBe(false);
    expect(can(actor, 'address.read')).toBe(false);
  });

  it('ungültiges Token fällt nicht auf das Session-Cookie zurück', async () => {
    const user = await createUser();
    const { token } = await sessionService.create({ ...base, userId: user.id });
    apiTokenMock.authenticate.mockResolvedValue(null);
    expect(
      await authenticateRequest(
        { ...none, authorization: 'Bearer ipam_pat_abc_falsch', sessionToken: token },
        meta(),
      ),
    ).toBeNull();
    // Ohne Bearer-Header gilt das Cookie.
    expect(await authenticateRequest({ ...none, sessionToken: token }, meta())).not.toBeNull();
  });

  it('fremde Bearer-Tokens und leere Header: nicht angemeldet, Dienst wird nicht gefragt', async () => {
    const user = await createUser();
    const { token } = await sessionService.create({ ...base, userId: user.id });
    for (const authorization of [
      'Bearer abc.def.ghi',
      'Bearer ',
      'Bearer',
      'bearer nicht-unser-format',
    ]) {
      expect(
        await authenticateRequest({ ...none, authorization, sessionToken: token }, meta()),
        authorization,
      ).toBeNull();
    }
    expect(apiTokenMock.authenticate).not.toHaveBeenCalled();
  });

  it('andere Schemata (Basic-Auth eines vorgeschalteten Proxys) stören die Session nicht', async () => {
    const user = await createUser();
    const { token } = await sessionService.create({ ...base, userId: user.id });
    expect(
      await authenticateRequest(
        { ...none, authorization: 'Basic dXNlcjpwYXNz', sessionToken: token },
        meta(),
      ),
    ).toMatchObject({ userId: user.id, authMethod: 'password' });
  });

  it('solange AP-B3 nicht gemergt ist (Stub), gibt es keine Token-Anmeldung', async () => {
    expect(
      await authenticateRequest({ ...none, authorization: 'Bearer ipam_pat_abc_secret' }, meta()),
    ).toBeNull();
  });

  it('ein Token-Dienst kann sich keine Session oder Dev-Grants erschleichen', async () => {
    const user = await createUser();
    apiTokenMock.authenticate.mockResolvedValue({
      ...tokenContext(user.id),
      authMethod: 'password',
    });
    expect(
      await authenticateRequest({ ...none, authorization: 'Bearer ipam_pat_a_b' }, meta()),
    ).toBeNull();
    apiTokenMock.authenticate.mockResolvedValue({
      ...tokenContext(user.id),
      devGrants: [{ role: 'superadmin', scope: { type: 'global' }, source: 'manual' }],
    });
    expect(
      await authenticateRequest({ ...none, authorization: 'Bearer ipam_pat_a_b' }, meta()),
    ).toBeNull();
  });
});

describe('Dev-Attrappe (IPAM_DEV_AUTH) als Rückfall', () => {
  it('ohne IPAM_DEV_AUTH wirkungslos', async () => {
    expect(await authenticateRequest({ ...none, devActor: 'superadmin' }, meta())).toBeNull();
  });

  it('mit IPAM_DEV_AUTH=1: Dev-Akteur ohne Datenbank', async () => {
    setEnv({ IPAM_DEV_AUTH: '1' });
    const context = await authenticateRequest({ ...none, devActor: 'netadmin@site:3' }, meta());
    expect(context).toMatchObject({ userType: 'staff', sessionId: null, authMethod: 'password' });
    const actor = await loadActor(context!);
    expect(actor.grants).toEqual([
      { role: 'netadmin', scope: { type: 'site', siteId: 3 }, source: 'manual' },
    ]);
    expect(visibilityFor(actor)).toMatchObject({ kind: 'sites', siteIds: [3] });

    const customer = await authenticateRequest(
      { ...none, devActor: encodeURIComponent('customer_admin@customer:7') },
      meta(),
    );
    expect(customer).toMatchObject({ userType: 'customer', customerId: 7 });
    // Ungültige Spezifikation: nicht angemeldet statt Fehler.
    expect(
      await authenticateRequest({ ...none, devActor: 'superadmin@site:1' }, meta()),
    ).toBeNull();
  });

  it('eine echte Session hat Vorrang vor der Dev-Attrappe', async () => {
    setEnv({ IPAM_DEV_AUTH: '1' });
    const user = await createUser({ displayName: 'Echt' });
    await assignRole(user.id, 'readonly');
    const { token } = await sessionService.create({ ...base, userId: user.id });
    const context = await authenticateRequest(
      { ...none, sessionToken: token, devActor: 'superadmin' },
      meta(),
    );
    expect(context).toMatchObject({ userId: user.id, displayName: 'Echt' });
    expect(context).not.toHaveProperty('devGrants');
    const actor = await loadActor(context!);
    expect(can(actor, 'user.manage')).toBe(false);

    // Ungültiges Cookie: Rückfall auf die Attrappe.
    const fallback = await authenticateRequest(
      { ...none, sessionToken: 'y'.repeat(43), devActor: 'superadmin' },
      meta(),
    );
    expect(fallback?.devGrants).toHaveLength(1);
  });

  it('in Produktion nie – auch nicht mit IPAM_DEV_AUTH=1', async () => {
    setEnv({ IPAM_DEV_AUTH: '1', NODE_ENV: 'production' });
    expect(await authenticateRequest({ ...none, devActor: 'superadmin' }, meta())).toBeNull();
    requestScope.jar.set('ipam_dev_actor', 'superadmin');
    requestScope.headers = new Headers({ 'x-ipam-dev-actor': 'superadmin' });
    vi.stubEnv('IPAM_DEV_ACTOR', 'superadmin');
    expect(await getAuthContext()).toBeNull();
  });

  it('Dev-Grants in einem Kontext werden ohne aktive Attrappe nicht akzeptiert', async () => {
    const forged: AuthContext = {
      userId: 1,
      userType: 'staff',
      customerId: null,
      displayName: 'Gefälscht',
      locale: 'de',
      authMethod: 'password',
      sessionId: null,
      mfa: true,
      reauthAt: new Date(),
      tokenScopes: null,
      readOnlyToken: false,
      requestId: 'r',
      ip: null,
      devGrants: [{ role: 'superadmin', scope: { type: 'global' }, source: 'manual' }],
    };
    await expect(loadActor(forged)).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  it('getAuthContext: Cookie vor Header vor IPAM_DEV_ACTOR', async () => {
    setEnv({ IPAM_DEV_AUTH: '1', IPAM_DEV_ACTOR: 'readonly' });
    expect((await getAuthContext())?.displayName).toBe('Dev (readonly)');
    requestScope.headers = new Headers({ 'x-ipam-dev-actor': 'operator' });
    expect((await getAuthContext())?.displayName).toBe('Dev (operator)');
    requestScope.jar.set('ipam_dev_actor', 'superadmin');
    expect((await getAuthContext())?.displayName).toBe('Dev (superadmin)');
  });
});

describe('Erzwungenes 2FA ohne Einrichtung (eingeschränkte Session)', () => {
  const totpStatus = (enabled: boolean) => ({
    enabled,
    confirmedAt: enabled ? new Date().toISOString() : null,
    recoveryCodesLeft: enabled ? 10 : 0,
    required: true,
  });

  it('erzwungen + nicht eingerichtet: angemeldet, aber ohne Rollen und markiert', async () => {
    const user = await createUser();
    await assignRole(user.id, 'superadmin');
    const { token } = await sessionService.create({ ...base, userId: user.id });
    totpMock.isRequiredFor.mockResolvedValue(true);
    totpMock.status.mockResolvedValue(totpStatus(false));

    const context = (await authenticateRequest({ ...none, sessionToken: token }, meta()))!;
    expect(context.userId).toBe(user.id);
    expect(requiresMfaSetup(context)).toBe(true);
    expect(totpMock.isRequiredFor).toHaveBeenCalledWith({ type: 'staff', customerId: null });

    requestScope.jar.set(sessionCookieName(), token);
    const actor = (await getActor())!;
    expect(isMfaSetupPending(actor)).toBe(true);
    // Der Superadmin hat bis zur Einrichtung keinerlei Rechte und sieht nichts.
    expect(actor.grants).toEqual([]);
    expect(can(actor, 'prefix.read')).toBe(false);
    expect(can(actor, 'user.manage')).toBe(false);
    expect(visibilityFor(actor).kind).toBe('none');
  });

  it('nach der Einrichtung ist die Session wieder vollwertig', async () => {
    const user = await createUser();
    await assignRole(user.id, 'netadmin');
    const { token } = await sessionService.create({ ...base, userId: user.id });
    totpMock.isRequiredFor.mockResolvedValue(true);
    totpMock.status.mockResolvedValue(totpStatus(false));
    requestScope.jar.set(sessionCookieName(), token);
    expect(isMfaSetupPending((await getActor())!)).toBe(true);

    totpMock.status.mockResolvedValue(totpStatus(true));
    const actor = (await getActor())!;
    expect(isMfaSetupPending(actor)).toBe(false);
    expect(can(actor, 'prefix.write')).toBe(true);
  });

  it('nicht erzwungen, bereits mit zweitem Faktor angemeldet oder Entra: keine Einschränkung', async () => {
    const user = await createUser();
    // Nicht erzwungen: der Status wird gar nicht erst gelesen.
    totpMock.isRequiredFor.mockResolvedValue(false);
    const plain = await sessionService.create({ ...base, userId: user.id });
    const context = (await authenticateRequest({ ...none, sessionToken: plain.token }, meta()))!;
    expect(requiresMfaSetup(context)).toBe(false);
    expect(totpMock.status).not.toHaveBeenCalled();

    resetMfaPolicyCache();
    totpMock.isRequiredFor.mockResolvedValue(true);
    totpMock.status.mockResolvedValue(totpStatus(false));
    // Session mit bestandenem zweitem Faktor.
    const withMfa = await sessionService.create({ ...base, stage: 'mfa_pending', userId: user.id });
    await sessionService.completeMfa(withMfa.session.id);
    expect(
      requiresMfaSetup(
        (await authenticateRequest({ ...none, sessionToken: withMfa.token }, meta()))!,
      ),
    ).toBe(false);
    // Entra bringt den zweiten Faktor über Conditional Access mit.
    const entra = await sessionService.create({ ...base, authMethod: 'entra', userId: user.id });
    expect(
      requiresMfaSetup(
        (await authenticateRequest({ ...none, sessionToken: entra.token }, meta()))!,
      ),
    ).toBe(false);
    // Nur die erste (einfache Passwort-)Session hat die Richtlinie überhaupt abgefragt.
    expect(totpMock.isRequiredFor).toHaveBeenCalledTimes(1);
  });

  it('die Richtlinie wird je Benutzergruppe kurz gecacht, der Status nie', async () => {
    const customer = await createCustomer();
    const a = await createUser({ customerId: customer.id });
    const b = await createUser({ customerId: customer.id });
    const staff = await createUser();
    totpMock.isRequiredFor.mockResolvedValue(true);
    totpMock.status.mockResolvedValue(totpStatus(false));
    for (const user of [a, b, a, staff]) {
      const { token } = await sessionService.create({ ...base, userId: user.id });
      await authenticateRequest({ ...none, sessionToken: token }, meta());
    }
    expect(totpMock.isRequiredFor).toHaveBeenCalledTimes(2);
    expect(totpMock.status).toHaveBeenCalledTimes(4);
  });

  it('ist die Richtlinie nicht lesbar, gibt es keinen Zugriff (fail-closed)', async () => {
    const user = await createUser();
    const { token } = await sessionService.create({ ...base, userId: user.id });
    totpMock.isRequiredFor.mockRejectedValue(new Error('db down'));
    await expect(authenticateRequest({ ...none, sessionToken: token }, meta())).rejects.toThrow(
      'db down',
    );
  });
});
