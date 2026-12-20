/**
 * Lokaler Login (AP-B1): einheitliche Fehlermeldung, Dummy-Verify, Rehash, Session-Fixation,
 * Sperren (Brute-Force) ohne Dauersperre, zweiter Faktor, Abmelden, Re-Authentifizierung, Audit.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticateRequest } from '@/server/auth/context';
import { hasPendingSecondFactor, loginService } from '@/server/auth/login-service';
import { passwordService } from '@/server/auth/password-service';
import { rateLimiter } from '@/server/auth/rate-limiter';
import { sessionCookieName, sessionService } from '@/server/auth/session-service';
import { loadActor } from '@/server/authz/actor';
import { RATE_LIMITS } from '@/server/contracts/auth';
import { getDb } from '@/server/db/client';
import { customers, sessions, users } from '@/server/db/schema';
import { RateLimitedError } from '@/server/errors';
import { assignRole, createCustomer, createUser } from '@tests/factories';
import {
  PASSWORD,
  ageRateLimits,
  auditActions,
  clearRateLimits,
  createLoginUser,
  enableTotp,
  entraMock,
  mailerMock,
  meta,
  requestScope,
  resetRequestScope,
  resetServiceMocks,
  sessionRows,
  totpMock,
  weakHash,
} from './support';

vi.mock('next/headers', async () => (await import('./support')).nextHeadersMock());
vi.mock('@/server/auth/totp-service', async () => (await import('./support')).totpServiceModule());
vi.mock('@/server/auth/entra-service', async () =>
  (await import('./support')).entraServiceModule(),
);
vi.mock('@/server/mail/mailer', async () => (await import('./support')).mailerModule());

const cookie = () => requestScope.jar.value(sessionCookieName());
const login = (email: string, password = PASSWORD, ip = '203.0.113.10', returnTo?: string) =>
  loginService.loginWithPassword({ email, password, ...(returnTo ? { returnTo } : {}) }, meta(ip));

/** Setzt nur das IP-Limit einer Adresse zurück (damit ein Test mehr als 30 Versuche senden kann). */
const clearIpLimit = (ip: string) => rateLimiter.reset(RATE_LIMITS.loginIp, ip);

/** Ersetzt Argon2 durch einen schnellen Vergleich – für Tests, die viele Versuche brauchen. */
function fastPasswords() {
  return vi
    .spyOn(passwordService, 'verify')
    .mockImplementation(async (hash, password) => hash !== null && password === PASSWORD);
}

beforeEach(async () => {
  resetRequestScope();
  resetServiceMocks();
  await clearRateLimits();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Anmelden mit Passwort', { timeout: 120_000 }, () => {
  it('Betreiber: Session, Cookie, Audit-Eintrag, last_login_at', async () => {
    const user = await createLoginUser({ email: 'admin@example.test', displayName: 'Admin' });
    const result = await login('admin@example.test');
    expect(result).toEqual({ status: 'ok', redirectTo: '/' });

    const token = cookie()!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(requestScope.jar.options(sessionCookieName())).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
    });
    const validated = await sessionService.validateWithUser(token);
    expect(validated?.user.id).toBe(user.id);
    expect(validated?.session).toMatchObject({
      stage: 'active',
      authMethod: 'password',
      ip: '203.0.113.10',
    });
    expect(validated?.session.reauthAt).not.toBeNull();

    const [row] = await getDb().select().from(users).where(eq(users.id, user.id));
    expect(Date.now() - row!.lastLoginAt!.getTime()).toBeLessThan(10_000);

    const entry = (await auditActions('auth.login.success')).find((e) => e.entityId === user.id);
    expect(entry).toMatchObject({
      actorUserId: user.id,
      actorLabel: 'Admin',
      actorType: 'user',
      authMethod: 'password',
      ip: '203.0.113.10',
      entityType: 'user',
      diff: { method: 'password', mfa: false },
    });
    // Sprache des Kontos als Cookie (nur wenn der Benutzer noch keine gewählt hat).
    expect(requestScope.jar.value('ipam_locale')).toBe('de');
  });

  it('E-Mail ohne Rücksicht auf Groß-/Kleinschreibung und Leerraum', async () => {
    await createLoginUser({ email: 'gross@example.test' });
    expect((await login('  Gross@Example.TEST ')).status).toBe('ok');
  });

  it('Kundenbenutzer landen im Portal', async () => {
    const customer = await createCustomer();
    await createLoginUser({ email: 'kunde@example.test', customerId: customer.id });
    expect(await login('kunde@example.test')).toEqual({ status: 'ok', redirectTo: '/portal' });
  });

  it('returnTo nur relativ (kein Open Redirect)', async () => {
    await createLoginUser({ email: 'return@example.test' });
    expect(
      await login('return@example.test', PASSWORD, '203.0.113.10', '/prefixes/3?tab=free'),
    ).toEqual({
      status: 'ok',
      redirectTo: '/prefixes/3?tab=free',
    });
    for (const bad of [
      'https://evil.example/x',
      '//evil.example',
      '/\\evil.example',
      'javascript:alert(1)',
    ]) {
      resetRequestScope();
      expect(await login('return@example.test', PASSWORD, '203.0.113.10', bad), bad).toEqual({
        status: 'ok',
        redirectTo: '/',
      });
    }
  });

  it('eine vom Benutzer gewählte Sprache bleibt erhalten', async () => {
    await createLoginUser({ email: 'sprache@example.test', locale: 'de' });
    requestScope.jar.set('ipam_locale', 'en');
    await login('sprache@example.test');
    expect(requestScope.jar.value('ipam_locale')).toBe('en');
  });

  it('mustChangePassword ⇒ password_change_required (angemeldet, aber zur Kontoseite)', async () => {
    await createLoginUser({ email: 'wechsel@example.test', mustChangePassword: true });
    expect(await login('wechsel@example.test')).toEqual({ status: 'password_change_required' });
    expect(cookie()).toBeDefined();
  });
});

describe('Einheitliche Meldung „Anmeldung fehlgeschlagen“', { timeout: 120_000 }, () => {
  it('unbekanntes Konto, falsches Passwort, deaktiviert, eingeladen, ohne Passwort, gesperrter/gelöschter Kunde, gelöschtes Konto: nicht unterscheidbar', async () => {
    const suspended = await createCustomer({ status: 'suspended' });
    const deletedCustomer = await createCustomer({ deletedAt: new Date() });
    await createLoginUser({ email: 'ok@example.test' });
    await createLoginUser({ email: 'disabled@example.test', status: 'disabled' });
    await createLoginUser({ email: 'invited@example.test', status: 'invited' });
    await createLoginUser({ email: 'nopassword@example.test', password: null });
    await createLoginUser({ email: 'suspended@example.test', customerId: suspended.id });
    await createLoginUser({
      email: 'deletedcustomer@example.test',
      customerId: deletedCustomer.id,
    });
    await createLoginUser({ email: 'deleted@example.test', deletedAt: new Date() });

    const attempts: Array<[string, string, string]> = [
      ['unbekannt', 'niemand@example.test', PASSWORD],
      ['falsches Passwort', 'ok@example.test', 'falsch-falsch-falsch'],
      ['deaktiviert', 'disabled@example.test', PASSWORD],
      ['eingeladen', 'invited@example.test', PASSWORD],
      ['ohne Passwort', 'nopassword@example.test', PASSWORD],
      ['Kunde gesperrt', 'suspended@example.test', PASSWORD],
      ['Kunde gelöscht', 'deletedcustomer@example.test', PASSWORD],
      ['Konto gelöscht', 'deleted@example.test', PASSWORD],
    ];
    const sessionsBefore = (await getDb().select().from(sessions)).length;
    const auditBefore = (await auditActions('auth.login.failure')).length;
    const results = [];
    for (const [label, email, password] of attempts) {
      resetRequestScope();
      const result = await login(email, password);
      results.push(result);
      expect(result, label).toEqual({ status: 'failed' });
      expect(cookie(), label).toBeUndefined();
    }
    // Wortgleich – nach außen gibt es genau eine Antwort.
    expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(await getDb().select().from(sessions)).toHaveLength(sessionsBefore);

    // Intern steht der Grund im Audit-Log (nicht in der Antwort).
    const failures = (await auditActions('auth.login.failure')).slice(auditBefore);
    const reasons = failures.map((e) => [e.entityLabel, (e.diff as { reason: string }).reason]);
    expect(reasons).toEqual([
      ['niemand@example.test', 'unknown_account'],
      ['ok@example.test', 'bad_password'],
      ['disabled@example.test', 'inactive'],
      ['invited@example.test', 'inactive'],
      ['nopassword@example.test', 'no_password'],
      ['suspended@example.test', 'inactive'],
      ['deletedcustomer@example.test', 'inactive'],
      ['deleted@example.test', 'unknown_account'],
    ]);
    const failure = failures[0]!;
    expect(failure).toMatchObject({
      actorUserId: null,
      actorType: 'user',
      ip: '203.0.113.10',
      entityId: null,
    });
    // Das eingegebene Passwort steht nirgends im Audit-Log.
    expect(JSON.stringify(await auditActions())).not.toContain('falsch-falsch-falsch');
  });

  it('Dummy-Verify bei unbekanntem Konto und bei Konto ohne Passwort (gleiche Rechenzeit)', async () => {
    await createLoginUser({ email: 'timing@example.test' });
    await createLoginUser({ email: 'timing-nopw@example.test', password: null });
    const verify = vi.spyOn(passwordService, 'verify');

    await login('gibt-es-nicht@example.test', 'irgendwas-langes-1');
    expect(verify).toHaveBeenLastCalledWith(null, 'irgendwas-langes-1');
    await login('timing-nopw@example.test', 'irgendwas-langes-1');
    expect(verify).toHaveBeenLastCalledWith(null, 'irgendwas-langes-1');
    await login('timing@example.test', 'irgendwas-langes-1');
    expect(verify).toHaveBeenLastCalledWith(
      expect.stringMatching(/^\$argon2id\$/),
      'irgendwas-langes-1',
    );
    expect(verify).toHaveBeenCalledTimes(3);

    // Gemessen: unbekanntes Konto ist nicht auffällig schneller als ein falsches Passwort.
    verify.mockRestore();
    await clearRateLimits();
    const time = async (email: string) => {
      const started = performance.now();
      await login(email, 'irgendwas-langes-2');
      return performance.now() - started;
    };
    const known = await time('timing@example.test');
    const unknown = await time('wirklich-niemand@example.test');
    expect(unknown).toBeGreaterThan(known / 4);
  });
});

describe('Rehash bei veralteten Parametern', { timeout: 120_000 }, () => {
  it('rechnet den Hash beim erfolgreichen Login neu – nicht bei Fehlversuchen', async () => {
    const old = await weakHash();
    const user = await createUser({ email: 'rehash@example.test', passwordHash: old });
    expect(passwordService.needsRehash(old)).toBe(true);

    expect((await login('rehash@example.test', 'falsch-falsch-falsch')).status).toBe('failed');
    const [unchanged] = await getDb().select().from(users).where(eq(users.id, user.id));
    expect(unchanged!.passwordHash).toBe(old);

    expect((await login('rehash@example.test')).status).toBe('ok');
    const [row] = await getDb().select().from(users).where(eq(users.id, user.id));
    expect(row!.passwordHash).not.toBe(old);
    expect(row!.passwordHash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(passwordService.needsRehash(row!.passwordHash!)).toBe(false);
    expect(await passwordService.verify(row!.passwordHash, PASSWORD)).toBe(true);
  });

  it('aktuelle Hashes bleiben unverändert', async () => {
    const user = await createLoginUser({ email: 'aktuell@example.test' });
    await login('aktuell@example.test');
    const [row] = await getDb().select().from(users).where(eq(users.id, user.id));
    expect(row!.passwordHash).toBe(user.passwordHash);
  });
});

describe('Session-Fixation', () => {
  beforeEach(() => {
    fastPasswords();
  });

  it('ein vor dem Login gesetztes Token wird nie zur Session des Opfers', async () => {
    const victim = await createLoginUser({ email: 'opfer@example.test' });
    const planted = Buffer.alloc(32, 9).toString('base64url');
    requestScope.jar.set(sessionCookieName(), planted);

    expect((await login('opfer@example.test')).status).toBe('ok');
    expect(cookie()).not.toBe(planted);
    expect(await sessionService.validate(planted)).toBeNull();
    expect((await sessionService.validateWithUser(cookie()!))?.user.id).toBe(victim.id);
  });

  it('das gültige Token eines Angreifers im Browser des Opfers wird beim Login verworfen', async () => {
    await createLoginUser({ email: 'angreifer@example.test' });
    const victim = await createLoginUser({ email: 'opfer2@example.test' });

    await login('angreifer@example.test');
    const attackerToken = cookie()!;
    // Der Browser des Opfers trägt das Token des Angreifers (z. B. per untergeschobenem Cookie).
    expect((await login('opfer2@example.test')).status).toBe('ok');

    expect(cookie()).not.toBe(attackerToken);
    expect(await sessionService.validate(attackerToken)).toBeNull();
    expect((await sessionService.validateWithUser(cookie()!))?.user.id).toBe(victim.id);
  });

  it('jede Anmeldung erzeugt ein neues Token', async () => {
    await createLoginUser({ email: 'zweimal@example.test' });
    await login('zweimal@example.test');
    const first = cookie()!;
    await login('zweimal@example.test');
    expect(cookie()).not.toBe(first);
    expect(await sessionService.validate(first)).toBeNull();
  });

  it('ein fehlgeschlagener Login lässt eine bestehende Session unberührt und setzt kein Cookie', async () => {
    await createLoginUser({ email: 'bestehend@example.test' });
    await login('bestehend@example.test');
    const token = cookie()!;
    expect((await login('bestehend@example.test', 'falsch-falsch-falsch')).status).toBe('failed');
    expect(cookie()).toBe(token);
    expect(await sessionService.validate(token)).not.toBeNull();
  });
});

describe('Sperren (Brute-Force-Schutz)', () => {
  beforeEach(() => {
    fastPasswords();
  });

  it('Konto + IP: nach 5 Fehlversuchen scheitert auch das richtige Passwort – nur von dieser Adresse', async () => {
    await createLoginUser({ email: 'lock@example.test' });
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await login('lock@example.test', 'falsch'), `Versuch ${attempt}`).toEqual({
        status: 'failed',
      });
    }
    // Der fünfte Fehlversuch löst die Sperre aus und nennt die Wartezeit.
    const fifth = await login('lock@example.test', 'falsch');
    expect(fifth.status).toBe('failed');
    expect(fifth).toHaveProperty('retryAfterSeconds');

    const blocked = await login('lock@example.test', PASSWORD);
    expect(blocked.status).toBe('failed');
    if (blocked.status !== 'failed') throw new Error('unreachable');
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(900);
    expect(cookie()).toBeUndefined();

    // Von einer anderen Adresse kann sich der Inhaber weiter anmelden.
    expect((await login('lock@example.test', PASSWORD, '198.51.100.20')).status).toBe('ok');
    // Andere Konten von der gesperrten Adresse sind nicht betroffen.
    await createLoginUser({ email: 'nachbar@example.test' });
    resetRequestScope();
    expect((await login('nachbar@example.test', PASSWORD)).status).toBe('ok');
  });

  it('unbekannte Konten verhalten sich beim Sperren genauso (keine Enumeration)', async () => {
    const outcomes = [];
    for (let attempt = 1; attempt <= 6; attempt++)
      outcomes.push(await login('phantom@example.test', 'falsch'));
    expect(outcomes.slice(0, 4)).toEqual(Array(4).fill({ status: 'failed' }));
    expect(outcomes[4]).toHaveProperty('retryAfterSeconds');
    expect(outcomes[5]).toHaveProperty('retryAfterSeconds');
  });

  it('keine Dauersperre: nach Ablauf des Fensters ist der Login wieder möglich', async () => {
    await createLoginUser({ email: 'ablauf@example.test' });
    for (let attempt = 1; attempt <= 5; attempt++) await login('ablauf@example.test', 'falsch');
    expect((await login('ablauf@example.test')).status).toBe('failed');

    // Fortgesetzte Versuche während der Sperre verlängern sie nicht.
    const before = await rateLimiter.peek(
      RATE_LIMITS.loginAccountIp,
      'ablauf@example.test|203.0.113.10',
    );
    for (let attempt = 1; attempt <= 3; attempt++) await login('ablauf@example.test', 'falsch');
    const after = await rateLimiter.peek(
      RATE_LIMITS.loginAccountIp,
      'ablauf@example.test|203.0.113.10',
    );
    expect(after.retryAfterSeconds).toBeLessThanOrEqual(before.retryAfterSeconds);

    await ageRateLimits(901);
    expect((await login('ablauf@example.test')).status).toBe('ok');
  });

  it('erfolgreicher Login setzt den Zähler Konto + IP zurück', async () => {
    await createLoginUser({ email: 'reset@example.test' });
    for (let attempt = 1; attempt <= 4; attempt++) await login('reset@example.test', 'falsch');
    expect((await login('reset@example.test')).status).toBe('ok');
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await login('reset@example.test', 'falsch')).toEqual({ status: 'failed' });
    }
    expect((await login('reset@example.test')).status).toBe('ok');
  });

  it('Konto: nach 10 Fehlversuchen von verschiedenen Adressen ist das Konto 15 Minuten gesperrt – mit Audit und Mail', async () => {
    const user = await createLoginUser({
      email: 'konto@example.test',
      displayName: 'Konto Inhaber',
    });
    const isConfigured = mailerMock.isConfigured.mockReturnValue(true);
    const send = mailerMock.send.mockResolvedValue(undefined);
    const locks = async () =>
      (await auditActions('auth.account.locked')).filter((e) => e.entityId === user.id);

    for (let attempt = 1; attempt <= 9; attempt++) {
      expect(await login('konto@example.test', 'falsch', `198.51.100.${attempt}`)).toEqual({
        status: 'failed',
      });
    }
    // Der zehnte Fehlversuch erschöpft das Kontingent: die Antwort nennt die Wartezeit.
    expect(await login('konto@example.test', 'falsch', '198.51.100.10')).toEqual({
      status: 'failed',
      retryAfterSeconds: 900,
    });
    expect(await locks()).toHaveLength(0);

    // Der nächste Versuch wird nicht mehr geprüft – auch nicht mit richtigem Passwort und von
    // einer anderen Adresse. Er löst die Sperre aus: 15 Minuten ab jetzt.
    const blocked = await login('konto@example.test', PASSWORD, '192.0.2.99');
    expect(blocked).toMatchObject({ status: 'failed' });
    if (blocked.status !== 'failed') throw new Error('unreachable');
    expect(blocked.retryAfterSeconds).toBeGreaterThan(890);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(900);
    expect(cookie()).toBeUndefined();

    const locked = await locks();
    expect(locked).toHaveLength(1);
    expect(locked[0]).toMatchObject({
      entityType: 'user',
      entityId: user.id,
      entityLabel: 'konto@example.test',
      ip: '192.0.2.99',
    });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(isConfigured).toHaveBeenCalled();
    expect(send.mock.calls[0]![0]).toMatchObject({
      to: 'konto@example.test',
      template: 'account_locked',
      data: { displayName: 'Konto Inhaber', minutes: '15' },
    });

    // Weitere Versuche erzeugen keinen zweiten Eintrag, keine zweite Mail – und verlängern nichts.
    const again = await login('konto@example.test', 'falsch', '192.0.2.50');
    if (again.status !== 'failed') throw new Error('unreachable');
    expect(again.retryAfterSeconds).toBeLessThanOrEqual(blocked.retryAfterSeconds!);
    expect(await locks()).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);

    // Keine Dauersperre: nach 15 Minuten wieder frei.
    await ageRateLimits(901);
    expect((await login('konto@example.test', PASSWORD, '192.0.2.99')).status).toBe('ok');
  });

  it('eine einzelne Adresse kann ein Konto nicht für andere sperren', async () => {
    await createLoginUser({ email: 'einzeln@example.test' });
    // 50 Versuche von einer Adresse: fünf werden geprüft, der Rest scheitert an Konto + Adresse.
    for (let attempt = 1; attempt <= 50; attempt++) {
      if (attempt === 30) await clearIpLimit('192.0.2.150');
      await login('einzeln@example.test', 'falsch', '192.0.2.150');
    }
    // Der Inhaber meldet sich von seiner Adresse weiter an.
    expect((await login('einzeln@example.test', PASSWORD, '198.51.100.77')).status).toBe('ok');
  });

  it('erfolgreiche Logins zählen nicht als Fehlversuche (kein Aussperren durch häufiges Anmelden)', async () => {
    await createLoginUser({ email: 'fleissig@example.test' });
    for (let attempt = 1; attempt <= 9; attempt++) {
      await login('fleissig@example.test', 'falsch', `198.51.100.${attempt}`);
    }
    for (let round = 1; round <= 15; round++) {
      resetRequestScope();
      expect(
        (await login('fleissig@example.test', PASSWORD, '192.0.2.77')).status,
        `Login ${round}`,
      ).toBe('ok');
    }
    // Ein weiterer Fehlversuch ist der zehnte – erst danach ist Schluss.
    expect(await login('fleissig@example.test', 'falsch', '198.51.100.10')).toMatchObject({
      status: 'failed',
      retryAfterSeconds: 900,
    });
    expect((await login('fleissig@example.test', PASSWORD, '192.0.2.77')).status).toBe('failed');
  });

  it('parallele Versuche: nie mehr als 5 Passwortprüfungen je Konto und Adresse', async () => {
    await createLoginUser({ email: 'parallel@example.test' });
    const verify = vi.mocked(passwordService.verify);
    verify.mockClear();
    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) => login('parallel@example.test', `falsch-${i}`)),
    );
    expect(results.every((r) => r.status === 'failed')).toBe(true);
    // Geprüft (gegen den echten Hash) wurden höchstens fünf; alle übrigen liefen ins Dummy-Verify.
    const real = verify.mock.calls.filter(([hash]) => hash !== null);
    expect(real).toHaveLength(5);
    expect(verify.mock.calls.filter(([hash]) => hash === null)).toHaveLength(20);
    // Auch das richtige Passwort wird jetzt nicht mehr geprüft.
    verify.mockClear();
    expect((await login('parallel@example.test', PASSWORD)).status).toBe('failed');
    expect(verify.mock.calls.filter(([hash]) => hash !== null)).toHaveLength(0);
  });

  it('parallele Versuche über viele Adressen: nie mehr als 10 Passwortprüfungen je Konto, genau eine Sperrmeldung', async () => {
    const user = await createLoginUser({ email: 'verteilt@example.test' });
    mailerMock.isConfigured.mockReturnValue(true);
    const send = mailerMock.send.mockResolvedValue(undefined);
    const verify = vi.mocked(passwordService.verify);
    verify.mockClear();
    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        login('verteilt@example.test', `falsch-${i}`, `198.51.100.${i + 1}`),
      ),
    );
    expect(verify.mock.calls.filter(([hash]) => hash !== null)).toHaveLength(10);
    const locks = (await auditActions('auth.account.locked')).filter((e) => e.entityId === user.id);
    expect(locks).toHaveLength(1);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

  it('ohne Mailer (AP-B3 nicht gemergt bzw. kein SMTP) funktioniert die Sperre trotzdem', async () => {
    await createLoginUser({ email: 'ohnemail@example.test' });
    for (let attempt = 1; attempt <= 10; attempt++) {
      await login('ohnemail@example.test', 'falsch', `198.51.100.${attempt}`);
    }
    expect((await login('ohnemail@example.test', PASSWORD, '192.0.2.99')).status).toBe('failed');
  });

  it('IP: 30 Fehlversuche einer Adresse ⇒ 429 mit Wartezeit – auch für andere Konten', async () => {
    await createLoginUser({ email: 'ipopfer@example.test' });
    for (let attempt = 1; attempt <= 30; attempt++) {
      expect((await login(`spray${attempt}@example.test`, 'falsch', '192.0.2.200')).status).toBe(
        'failed',
      );
    }
    const error = await login('ipopfer@example.test', PASSWORD, '192.0.2.200').catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).status).toBe(429);
    expect((error as RateLimitedError).retryAfterSeconds).toBeGreaterThan(0);
    // Von einer anderen Adresse unberührt.
    expect((await login('ipopfer@example.test', PASSWORD, '192.0.2.201')).status).toBe('ok');
    await ageRateLimits(901);
    resetRequestScope();
    expect((await login('ipopfer@example.test', PASSWORD, '192.0.2.200')).status).toBe('ok');
  });

  it('ohne bekannte Client-IP gibt es kein IP-Limit, die Konto-Limits gelten weiter', async () => {
    await createLoginUser({ email: 'ohneip@example.test' });
    const noIp = (email: string, password: string) =>
      loginService.loginWithPassword({ email, password }, meta(null));
    for (let attempt = 1; attempt <= 31; attempt++)
      await noIp(`noip${attempt}@example.test`, 'falsch');
    expect((await noIp('ohneip@example.test', PASSWORD)).status).toBe('ok');
    for (let attempt = 1; attempt <= 5; attempt++) await noIp('ohneip@example.test', 'falsch');
    expect((await noIp('ohneip@example.test', PASSWORD)).status).toBe('failed');
  });
});

describe('Zweiter Faktor', () => {
  const secondFactor = (code: string, returnTo?: string) =>
    loginService.verifySecondFactor({ code, ...(returnTo ? { returnTo } : {}) }, meta());
  const contextOf = (token: string | undefined) =>
    authenticateRequest(
      { authorization: null, sessionToken: token ?? null, devActor: null },
      meta(),
    );

  beforeEach(() => {
    fastPasswords();
  });

  it('ohne eingerichtetes 2FA gibt es keinen zweiten Schritt (2FA ist optional)', async () => {
    await createLoginUser({ email: 'ohne2fa@example.test' });
    expect((await login('ohne2fa@example.test')).status).toBe('ok');
    expect((await contextOf(cookie()))?.mfa).toBe(false);
  });

  it('mit 2FA: mfa_pending gilt nicht als angemeldet; nach dem Code aktiv mit neuem Token', async () => {
    const user = await createLoginUser({ email: 'mit2fa@example.test' });
    await assignRole(user.id, 'netadmin');
    enableTotp();

    expect(await login('mit2fa@example.test')).toEqual({ status: 'mfa_required' });
    const pendingToken = cookie()!;
    expect((await sessionService.validate(pendingToken))?.stage).toBe('mfa_pending');
    // Halbfertiger Login: nirgends angemeldet.
    expect(await contextOf(pendingToken)).toBeNull();
    expect(await hasPendingSecondFactor()).toBe(true);
    const successes = async () =>
      (await auditActions('auth.login.success')).filter((e) => e.entityId === user.id);
    expect(await successes()).toHaveLength(0);
    const [before] = await getDb().select().from(users).where(eq(users.id, user.id));
    expect(before!.lastLoginAt).toBeNull();

    expect(await secondFactor('123456', '/prefixes')).toEqual({
      status: 'ok',
      redirectTo: '/prefixes',
    });
    const activeToken = cookie()!;
    // Rotation nach dem zweiten Faktor: das Token des halbfertigen Logins ist wertlos.
    expect(activeToken).not.toBe(pendingToken);
    expect(await sessionService.validate(pendingToken)).toBeNull();

    const context = await contextOf(activeToken);
    expect(context).toMatchObject({ userId: user.id, mfa: true, authMethod: 'password' });
    expect(context!.reauthAt).not.toBeNull();
    expect((await loadActor(context!)).grants).toEqual([
      { role: 'netadmin', scope: { type: 'global' }, source: 'manual' },
    ]);
    expect(await hasPendingSecondFactor()).toBe(false);
    expect(await successes()).toHaveLength(1);
    expect((await successes())[0]).toMatchObject({
      entityId: user.id,
      diff: { method: 'password', mfa: true },
    });
  });

  it('5 Fehlversuche verwerfen den Login-Vorgang – danach hilft auch der richtige Code nicht', async () => {
    const user = await createLoginUser({ email: 'falschercode@example.test' });
    enableTotp();
    await login('falschercode@example.test');
    const pendingToken = cookie()!;

    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await secondFactor('000000'), `Versuch ${attempt}`).toEqual({ status: 'failed' });
      expect(cookie()).toBe(pendingToken);
    }
    expect(await secondFactor('000000')).toEqual({ status: 'failed' });
    // Verworfen: Cookie weg, Session gelöscht.
    expect(cookie()).toBeUndefined();
    expect(await sessionRows(user.id)).toHaveLength(0);
    expect(await hasPendingSecondFactor()).toBe(false);

    requestScope.jar.set(sessionCookieName(), pendingToken);
    expect(await secondFactor('123456')).toEqual({ status: 'failed' });
    expect(await contextOf(pendingToken)).toBeNull();

    const reasons = (await auditActions('auth.login.failure'))
      .filter((e) => e.entityId === user.id)
      .map((e) => (e.diff as { reason: string }).reason);
    expect(reasons).toEqual([
      'bad_second_factor',
      'bad_second_factor',
      'bad_second_factor',
      'bad_second_factor',
      'second_factor_discarded',
    ]);
  });

  it('parallele Versuche: nie mehr als 5 Codes je Login-Vorgang', async () => {
    const user = await createLoginUser({ email: 'parallelcode@example.test' });
    enableTotp({ code: '654321' });
    await login('parallelcode@example.test');
    totpMock.verify.mockClear();
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => secondFactor(String(100000 + i))),
    );
    expect(results.every((r) => r.status === 'failed')).toBe(true);
    expect(totpMock.verify).toHaveBeenCalledTimes(5);
    expect(await sessionRows(user.id)).toHaveLength(0);
    expect(await secondFactor('654321')).toEqual({ status: 'failed' });
  });

  it('ohne laufenden Login-Vorgang ist kein Code einlösbar', async () => {
    await createLoginUser({ email: 'direkt@example.test' });
    totpMock.verify.mockResolvedValue({ ok: true, usedRecoveryCode: false });
    expect(await secondFactor('123456')).toEqual({ status: 'failed' });
    // Auch nicht mit einer bereits aktiven Session.
    await login('direkt@example.test');
    const token = cookie()!;
    expect(await secondFactor('123456')).toEqual({ status: 'failed' });
    expect(cookie()).toBe(token);
  });

  it('abgelaufener Login-Vorgang: Code wird nicht mehr angenommen', async () => {
    const user = await createLoginUser({ email: 'zuspaet@example.test' });
    enableTotp();
    await login('zuspaet@example.test');
    await getDb()
      .update(sessions)
      .set({
        idleExpiresAt: new Date(Date.now() - 1000),
        absoluteExpiresAt: new Date(Date.now() - 1000),
      })
      .where(eq(sessions.userId, user.id));
    expect(await secondFactor('123456')).toEqual({ status: 'failed' });
    expect(cookie()).toBeUndefined();
  });

  it('erzwungenes 2FA ohne Einrichtung ⇒ mfa_setup_required', async () => {
    const customer = await createCustomer({ require2fa: true });
    await createLoginUser({ email: 'pflicht@example.test', customerId: customer.id });
    totpMock.status.mockResolvedValue({
      enabled: false,
      confirmedAt: null,
      recoveryCodesLeft: 0,
      required: true,
    });
    const isRequiredFor = totpMock.isRequiredFor.mockResolvedValue(true);
    expect(await login('pflicht@example.test')).toEqual({ status: 'mfa_setup_required' });
    expect(isRequiredFor).toHaveBeenCalledWith({ type: 'customer', customerId: customer.id });
    expect(cookie()).toBeDefined();
  });

  it('ist der 2FA-Zustand nicht lesbar, wird nicht ohne zweiten Faktor angemeldet', async () => {
    await createLoginUser({ email: 'kaputt@example.test' });
    totpMock.status.mockRejectedValue(new Error('db down'));
    totpMock.isRequiredFor.mockResolvedValue(false);
    await expect(login('kaputt@example.test')).rejects.toThrow('db down');
    expect(cookie()).toBeUndefined();
  });
});

describe('Abmelden', () => {
  beforeEach(() => {
    fastPasswords();
  });

  it('beendet die Session serverseitig, löscht das Cookie und schreibt auth.logout', async () => {
    const user = await createLoginUser({
      email: 'logout@example.test',
      displayName: 'Logout Test',
    });
    await login('logout@example.test');
    const token = cookie()!;
    const [session] = await sessionRows(user.id);

    await loginService.logout(meta());
    expect(cookie()).toBeUndefined();
    expect(await sessionService.validate(token)).toBeNull();
    expect(await sessionRows(user.id)).toHaveLength(0);
    expect((await auditActions('auth.logout')).at(-1)).toMatchObject({
      actorUserId: user.id,
      actorLabel: 'Logout Test',
      entityType: 'session',
      entityId: session!.id,
    });
    // Das alte Cookie lässt sich nicht wiederverwenden.
    requestScope.jar.set(sessionCookieName(), token);
    expect(
      await authenticateRequest(
        { authorization: null, sessionToken: token, devActor: null },
        meta(),
      ),
    ).toBeNull();
  });

  it('ohne Session wirkungslos (kein Fehler, kein Audit-Eintrag)', async () => {
    const before = (await auditActions('auth.logout')).length;
    await expect(loginService.logout(meta())).resolves.toBeUndefined();
    requestScope.jar.set(sessionCookieName(), Buffer.alloc(32, 3).toString('base64url'));
    await expect(loginService.logout(meta())).resolves.toBeUndefined();
    expect(cookie()).toBeUndefined();
    expect(await auditActions('auth.logout')).toHaveLength(before);
  });

  it('meldet nur die eigene Session ab', async () => {
    const user = await createLoginUser({ email: 'zweigeraete@example.test' });
    await login('zweigeraete@example.test');
    const laptop = cookie()!;
    resetRequestScope();
    await login('zweigeraete@example.test');
    await loginService.logout(meta());
    expect(await sessionService.validate(laptop)).not.toBeNull();
    expect(await sessionRows(user.id)).toHaveLength(1);
  });
});

describe('Re-Authentifizierung (Step-up)', () => {
  beforeEach(() => {
    fastPasswords();
  });

  async function loggedIn(email: string) {
    const user = await createLoginUser({ email });
    await login(email);
    const token = cookie()!;
    requestScope.headers = new Headers();
    const context = (await authenticateRequest(
      { authorization: null, sessionToken: token, devActor: null },
      meta(),
    ))!;
    return { user, token, actor: await loadActor(context) };
  }

  it('richtiges Passwort setzt reauth_at neu, falsches nicht', async () => {
    const { actor, token, user } = await loggedIn('reauth@example.test');
    await getDb()
      .update(sessions)
      .set({ reauthAt: new Date(Date.now() - 3_600_000) })
      .where(eq(sessions.userId, user.id));

    expect(await loginService.reauthenticate(actor, { password: 'falsch' }, meta())).toEqual({
      ok: false,
    });
    expect(
      Date.now() - (await sessionService.validate(token))!.reauthAt!.getTime(),
    ).toBeGreaterThan(3_000_000);

    expect(await loginService.reauthenticate(actor, { password: PASSWORD }, meta())).toEqual({
      ok: true,
    });
    expect(Date.now() - (await sessionService.validate(token))!.reauthAt!.getTime()).toBeLessThan(
      10_000,
    );
  });

  it('mit eingerichtetem 2FA zusätzlich der Code', async () => {
    const { actor } = await loggedIn('reauth2fa@example.test');
    enableTotp();
    expect(await loginService.reauthenticate(actor, { password: PASSWORD }, meta())).toEqual({
      ok: false,
    });
    expect(
      await loginService.reauthenticate(actor, { password: PASSWORD, code: '000000' }, meta()),
    ).toEqual({ ok: false });
    expect(
      await loginService.reauthenticate(actor, { password: PASSWORD, code: '123456' }, meta()),
    ).toEqual({ ok: true });
  });

  it('nur für die eigene Session; nach 5 Fehlversuchen gesperrt', async () => {
    const { actor } = await loggedIn('reauthlock@example.test');
    const stranger = await createUser();
    await expect(
      loginService.reauthenticate(
        { ...actor, userId: stranger.id },
        { password: PASSWORD },
        meta(),
      ),
    ).rejects.toMatchObject({ code: 'unauthenticated' });

    for (let attempt = 1; attempt <= 5; attempt++) {
      expect(await loginService.reauthenticate(actor, { password: 'falsch' }, meta())).toEqual({
        ok: false,
      });
    }
    await expect(
      loginService.reauthenticate(actor, { password: PASSWORD }, meta()),
    ).rejects.toBeInstanceOf(RateLimitedError);
  });

  it('deaktiviertes Konto kann nicht re-authentifizieren', async () => {
    const { actor, user } = await loggedIn('reauthdisabled@example.test');
    // Die Session wird beim nächsten Request ohnehin ungültig; hier zählt die Prüfung im Dienst.
    const customer = await createCustomer();
    void customer;
    await getDb().update(users).set({ status: 'disabled' }).where(eq(users.id, user.id));
    await expect(
      loginService.reauthenticate(actor, { password: PASSWORD }, meta()),
    ).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });
});

describe('Login-Wege', () => {
  it('lokal immer; Entra nur, wenn aktiv', async () => {
    // Stub aus AP-00 (AP-B2 nicht gemergt) ⇒ nur lokal.
    expect(await loginService.loginOptions()).toEqual({ local: true, entra: false });

    const isEnabled = entraMock.isEnabled;
    isEnabled.mockResolvedValue(true);
    expect(await loginService.loginOptions()).toEqual({ local: true, entra: true });
    isEnabled.mockResolvedValue(false);
    expect(await loginService.loginOptions()).toEqual({ local: true, entra: false });
    // Entra-Status nicht lesbar: der lokale Login bleibt.
    isEnabled.mockRejectedValue(new Error('db down'));
    expect(await loginService.loginOptions()).toEqual({ local: true, entra: false });
  });

  it('gesperrter Kunde: bestehende Session sofort ungültig, Login nicht mehr möglich', async () => {
    fastPasswords();
    const customer = await createCustomer();
    await createLoginUser({ email: 'gesperrt@example.test', customerId: customer.id });
    await login('gesperrt@example.test');
    const token = cookie()!;
    await getDb()
      .update(customers)
      .set({ status: 'suspended' })
      .where(eq(customers.id, customer.id));
    expect(
      await authenticateRequest(
        { authorization: null, sessionToken: token, devActor: null },
        meta(),
      ),
    ).toBeNull();
    resetRequestScope();
    expect(await login('gesperrt@example.test')).toEqual({ status: 'failed' });
  });
});
