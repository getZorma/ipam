/**
 * Sessions in der Datenbank (AP-B1): Token nur als SHA-256, Laufzeiten, Rotation, Widerruf,
 * Ungültigkeit bei deaktiviertem Benutzer / gesperrtem Kunden, Schutz vor Session-Fixation.
 */
import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MFA_PENDING_MINUTES,
  createSession,
  hashSessionToken,
  rotateSessionCookie,
  sessionCookieName,
  sessionService,
} from '@/server/auth/session-service';
import { resetEnvCache } from '@/server/config/env';
import { SESSION_COOKIE, SESSION_COOKIE_DEV } from '@/server/contracts/auth';
import { getDb } from '@/server/db/client';
import { customers, sessions, users } from '@/server/db/schema';
import { createCustomer, createUser, staffActor } from '@tests/factories';
import {
  allSessionRows,
  auditActions,
  requestScope,
  resetRequestScope,
  sessionRows,
} from './support';

vi.mock('next/headers', async () => (await import('./support')).nextHeadersMock());

const HOUR = 3_600_000;
const near = (actual: Date, expected: number, toleranceMs = 5_000) =>
  expect(Math.abs(actual.getTime() - expected)).toBeLessThan(toleranceMs);

const base = {
  authMethod: 'password',
  stage: 'active',
  ip: '203.0.113.7',
  userAgent: 'vitest',
} as const;

beforeEach(() => {
  resetRequestScope();
});

describe('create', () => {
  it('Token: 32 Byte Zufall (base64url); in der Datenbank steht nur SHA-256', async () => {
    const user = await createUser();
    const { token, session } = await sessionService.create({ ...base, userId: user.id });

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);

    const [row] = await sessionRows(user.id);
    expect(row!.id).toBe(session.id);
    expect(row!.tokenHash).toEqual(createHash('sha256').update(token).digest());
    // Das Token selbst steht in keiner Spalte.
    const [raw] = await getDb().execute(sql`SELECT * FROM sessions WHERE id = ${session.id}`);
    const dump = JSON.stringify(raw, (_key, value) =>
      value && value.type === 'Buffer' ? Buffer.from(value.data).toString('latin1') : value,
    );
    expect(dump).not.toContain(token);

    // Zwei Sessions desselben Benutzers haben verschiedene Tokens.
    const second = await sessionService.create({ ...base, userId: user.id });
    expect(second.token).not.toBe(token);
  });

  it('Laufzeiten: idle 8 h, absolut 7 Tage (lokal) bzw. 12 h (Entra)', async () => {
    const user = await createUser();
    const now = Date.now();
    const local = (await sessionService.create({ ...base, userId: user.id })).session;
    near(local.idleExpiresAt, now + 8 * HOUR);
    near(local.absoluteExpiresAt, now + 168 * HOUR);
    expect(local.stage).toBe('active');
    expect(local.mfaAt).toBeNull();
    near(local.reauthAt!, now);

    const entra = (await sessionService.create({ ...base, authMethod: 'entra', userId: user.id }))
      .session;
    near(entra.idleExpiresAt, now + 8 * HOUR);
    near(entra.absoluteExpiresAt, now + 12 * HOUR);
    expect(entra.authMethod).toBe('entra');
  });

  it('Laufzeiten sind konfigurierbar; idle nie länger als absolut', async () => {
    vi.stubEnv('SESSION_IDLE_HOURS', '24');
    vi.stubEnv('SESSION_ENTRA_ABSOLUTE_HOURS', '2');
    resetEnvCache();
    try {
      const user = await createUser();
      const now = Date.now();
      const entra = (await sessionService.create({ ...base, authMethod: 'entra', userId: user.id }))
        .session;
      near(entra.absoluteExpiresAt, now + 2 * HOUR);
      near(entra.idleExpiresAt, now + 2 * HOUR);
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }
  });

  it('mfa_pending: nur wenige Minuten gültig, ohne reauth_at', async () => {
    const user = await createUser();
    const now = Date.now();
    const { session } = await sessionService.create({
      ...base,
      stage: 'mfa_pending',
      userId: user.id,
    });
    expect(session.stage).toBe('mfa_pending');
    expect(session.reauthAt).toBeNull();
    near(session.absoluteExpiresAt, now + MFA_PENDING_MINUTES * 60_000);
    near(session.idleExpiresAt, now + MFA_PENDING_MINUTES * 60_000);
  });

  it('kürzt überlange IP/User-Agent', async () => {
    const user = await createUser();
    const { session } = await sessionService.create({
      ...base,
      userId: user.id,
      userAgent: 'x'.repeat(1000),
    });
    expect(session.userAgent).toHaveLength(255);
  });
});

describe('validate', () => {
  it('gültiges Token ⇒ Session; unbekannte oder verformte Tokens ⇒ null', async () => {
    const user = await createUser();
    const { token, session } = await sessionService.create({ ...base, userId: user.id });
    expect((await sessionService.validate(token))?.id).toBe(session.id);

    const other = (await sessionService.create({ ...base, userId: user.id })).token;
    await sessionService.revoke((await sessionService.validate(other))!.id);
    for (const bad of [
      other,
      '',
      'x',
      token.slice(0, 42),
      `${token}A`,
      token.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')),
      "' OR 1=1 --",
      session.id.toString(),
      hashSessionToken(token).toString('base64url'),
    ]) {
      expect(await sessionService.validate(bad), bad).toBeNull();
    }
  });

  it('liefert den Benutzer mit (validateWithUser)', async () => {
    const customer = await createCustomer();
    const user = await createUser({ customerId: customer.id, displayName: 'Erika', locale: 'en' });
    const { token } = await sessionService.create({ ...base, userId: user.id });
    expect((await sessionService.validateWithUser(token))?.user).toMatchObject({
      id: user.id,
      type: 'customer',
      customerId: customer.id,
      displayName: 'Erika',
      locale: 'en',
    });
  });

  it('verlängert die Idle-Frist – höchstens einmal je Minute und nie über die absolute Frist', async () => {
    const user = await createUser();
    const { token, session } = await sessionService.create({ ...base, userId: user.id });

    // Frisch gesehen: kein Schreibzugriff.
    const untouched = await sessionService.validate(token);
    expect(untouched!.lastSeenAt.getTime()).toBe(session.lastSeenAt.getTime());

    // Vor 2 Stunden zuletzt gesehen, Idle läuft in 6 Stunden ab.
    const twoHoursAgo = new Date(Date.now() - 2 * HOUR);
    await getDb()
      .update(sessions)
      .set({ lastSeenAt: twoHoursAgo, idleExpiresAt: new Date(Date.now() + 6 * HOUR) })
      .where(eq(sessions.id, session.id));
    const touched = await sessionService.validate(token);
    near(touched!.lastSeenAt, Date.now());
    near(touched!.idleExpiresAt, Date.now() + 8 * HOUR);
    const [row] = await sessionRows(user.id);
    near(row!.idleExpiresAt, Date.now() + 8 * HOUR);

    // Absolute Frist in 1 Stunde: Idle wird darauf begrenzt.
    const absolute = new Date(Date.now() + HOUR);
    await getDb()
      .update(sessions)
      .set({ lastSeenAt: twoHoursAgo, absoluteExpiresAt: absolute })
      .where(eq(sessions.id, session.id));
    const capped = await sessionService.validate(token);
    near(capped!.idleExpiresAt, absolute.getTime(), 1_500);
    near(capped!.absoluteExpiresAt, absolute.getTime(), 1_500);
  });

  it.each([
    ['Idle-Frist verstrichen', { idleExpiresAt: new Date(Date.now() - 1000) }],
    ['absolute Frist verstrichen', { absoluteExpiresAt: new Date(Date.now() - 1000) }],
  ])('%s ⇒ ungültig, Session wird gelöscht', async (_label, patch) => {
    const user = await createUser();
    const { token, session } = await sessionService.create({ ...base, userId: user.id });
    await getDb().update(sessions).set(patch).where(eq(sessions.id, session.id));
    expect(await sessionService.validate(token)).toBeNull();
    expect(await sessionRows(user.id)).toHaveLength(0);
  });

  it.each([
    [
      'deaktivierter Benutzer',
      async (userId: number) =>
        getDb().update(users).set({ status: 'disabled' }).where(eq(users.id, userId)),
    ],
    [
      'noch nicht aktivierter Benutzer',
      async (userId: number) =>
        getDb().update(users).set({ status: 'invited' }).where(eq(users.id, userId)),
    ],
    [
      'gelöschtes Konto',
      async (userId: number) =>
        getDb().update(users).set({ deletedAt: new Date() }).where(eq(users.id, userId)),
    ],
  ])('%s ⇒ Session sofort ungültig', async (_label, change) => {
    const user = await createUser();
    const { token } = await sessionService.create({ ...base, userId: user.id });
    expect(await sessionService.validate(token)).not.toBeNull();
    await change(user.id);
    expect(await sessionService.validate(token)).toBeNull();
    expect(await sessionRows(user.id)).toHaveLength(0);
  });

  it.each([
    ['gesperrter Kunde', { status: 'suspended' as const }],
    ['gelöschter Kunde', { deletedAt: new Date() }],
  ])('%s ⇒ Sessions seiner Benutzer ungültig, Betreiber unberührt', async (_label, patch) => {
    const customer = await createCustomer();
    const customerUser = await createUser({ customerId: customer.id });
    const staff = await createUser();
    const customerToken = (await sessionService.create({ ...base, userId: customerUser.id })).token;
    const staffToken = (await sessionService.create({ ...base, userId: staff.id })).token;

    await getDb().update(customers).set(patch).where(eq(customers.id, customer.id));
    expect(await sessionService.validate(customerToken)).toBeNull();
    expect(await sessionService.validate(staffToken)).not.toBeNull();
  });
});

describe('Rotation und Session-Fixation', () => {
  it('rotate: neues Token für dieselbe Session, das alte ist wertlos', async () => {
    const user = await createUser();
    const { token, session } = await sessionService.create({ ...base, userId: user.id });
    const rotated = await sessionService.rotate(session.id);
    expect(rotated.session.id).toBe(session.id);
    expect(rotated.token).not.toBe(token);
    expect(await sessionService.validate(token)).toBeNull();
    expect((await sessionService.validate(rotated.token))?.id).toBe(session.id);
    await expect(sessionService.rotate(999_999)).rejects.toThrow();
  });

  it('createSession übernimmt nie ein mitgebrachtes Token (Fixation)', async () => {
    const user = await createUser();
    // Der Angreifer hat dem Opfer ein selbst gewähltes Token als Cookie untergeschoben.
    const planted = Buffer.alloc(32, 7).toString('base64url');
    requestScope.jar.set(sessionCookieName(), planted);

    const session = await createSession({ ...base, userId: user.id });
    const issued = requestScope.jar.value(sessionCookieName())!;
    expect(issued).not.toBe(planted);
    expect(issued).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await sessionService.validate(planted)).toBeNull();
    expect((await sessionService.validate(issued))?.id).toBe(session.id);
  });

  it('createSession beendet die Session, die das Cookie zuvor benannte', async () => {
    const attacker = await createUser();
    const victim = await createUser();
    // Angreifer meldet sich selbst an und schiebt dem Opfer SEIN gültiges Token unter.
    const attackerSession = await sessionService.create({ ...base, userId: attacker.id });
    requestScope.jar.set(sessionCookieName(), attackerSession.token);

    await createSession({ ...base, userId: victim.id });
    const issued = requestScope.jar.value(sessionCookieName())!;

    // Das untergeschobene Token führt weder zum Opfer noch bleibt es gültig.
    expect(issued).not.toBe(attackerSession.token);
    expect(await sessionService.validate(attackerSession.token)).toBeNull();
    expect((await sessionService.validateWithUser(issued))?.user.id).toBe(victim.id);
    expect(await sessionRows(attacker.id)).toHaveLength(0);
  });

  it('Cookie: HttpOnly, SameSite=Lax, Path=/, Ablauf = absolute Frist; mit HTTPS `__Host-` + Secure', async () => {
    const user = await createUser();
    const session = await createSession({ ...base, userId: user.id });
    expect(sessionCookieName()).toBe(SESSION_COOKIE_DEV);
    expect(requestScope.jar.options(SESSION_COOKIE_DEV)).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: false,
    });
    expect(requestScope.jar.options(SESSION_COOKIE_DEV)!.expires!.getTime()).toBe(
      session.absoluteExpiresAt.getTime(),
    );

    process.env.BASE_URL = 'https://ipam.example.test';
    resetEnvCache();
    try {
      resetRequestScope();
      await createSession({ ...base, userId: user.id });
      expect(sessionCookieName()).toBe(SESSION_COOKIE);
      expect(SESSION_COOKIE).toBe('__Host-ipam_session');
      const options = requestScope.jar.options(SESSION_COOKIE)!;
      expect(options).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' });
      // `__Host-` verlangt: kein Domain-Attribut.
      expect(options).not.toHaveProperty('domain');
      expect(requestScope.jar.has(SESSION_COOKIE_DEV)).toBe(false);
    } finally {
      process.env.BASE_URL = 'http://localhost:3000';
      resetEnvCache();
    }
  });

  it('rotateSessionCookie ersetzt Token und Cookie', async () => {
    const user = await createUser();
    const session = await createSession({ ...base, userId: user.id });
    const before = requestScope.jar.value(sessionCookieName())!;
    await rotateSessionCookie(session.id);
    const after = requestScope.jar.value(sessionCookieName())!;
    expect(after).not.toBe(before);
    expect(await sessionService.validate(before)).toBeNull();
    expect((await sessionService.validate(after))?.id).toBe(session.id);
  });
});

describe('Zweiter Faktor', () => {
  it('completeMfa: aktiv, mfa_at und reauth_at gesetzt, reguläre Laufzeiten beginnen', async () => {
    const user = await createUser();
    const { token, session } = await sessionService.create({
      ...base,
      stage: 'mfa_pending',
      userId: user.id,
    });
    await sessionService.completeMfa(session.id);
    const now = Date.now();
    const active = (await sessionService.validate(token))!;
    expect(active.stage).toBe('active');
    near(active.mfaAt!, now);
    near(active.reauthAt!, now);
    near(active.absoluteExpiresAt, now + 168 * HOUR);
    near(active.idleExpiresAt, now + 8 * HOUR);
    // Nur aus mfa_pending heraus.
    await expect(sessionService.completeMfa(session.id)).rejects.toThrow();
    await expect(sessionService.completeMfa(999_999)).rejects.toThrow();
  });

  it('registerMfaFailure: nach 5 Fehlversuchen ist der Login-Vorgang verworfen', async () => {
    const user = await createUser();
    const { token, session } = await sessionService.create({
      ...base,
      stage: 'mfa_pending',
      userId: user.id,
    });
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await sessionService.registerMfaFailure(session.id), `Versuch ${attempt}`).toBe(true);
    }
    expect(await sessionService.registerMfaFailure(session.id)).toBe(false);
    expect(await sessionService.validate(token)).toBeNull();
    expect(await sessionRows(user.id)).toHaveLength(0);
    // Danach gibt es nichts mehr zu zählen.
    expect(await sessionService.registerMfaFailure(session.id)).toBe(false);
  });

  it('beginMfaAttempt: höchstens 5 Versuche je Login-Vorgang – auch parallel', async () => {
    const user = await createUser();
    const { token, session } = await sessionService.create({
      ...base,
      stage: 'mfa_pending',
      userId: user.id,
    });
    const results = await Promise.all(
      Array.from({ length: 20 }, () => sessionService.beginMfaAttempt(session.id)),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(results.filter((r) => r.last)).toHaveLength(1);
    // Mit dem ersten Versuch über dem Kontingent ist der Vorgang verworfen.
    expect(await sessionService.validate(token)).toBeNull();
    expect(await sessionService.beginMfaAttempt(session.id)).toEqual({
      allowed: false,
      last: false,
    });

    // Aktive Sessions haben kein Kontingent und werden nicht angetastet.
    const active = await sessionService.create({ ...base, userId: user.id });
    expect(await sessionService.beginMfaAttempt(active.session.id)).toEqual({
      allowed: false,
      last: false,
    });
    await sessionService.discardPending(active.session.id);
    expect(await sessionService.validate(active.token)).not.toBeNull();
  });

  it('Fehlversuche zählen nur für halbfertige Logins', async () => {
    const user = await createUser();
    const { session } = await sessionService.create({ ...base, userId: user.id });
    expect(await sessionService.registerMfaFailure(session.id)).toBe(false);
    expect(await sessionRows(user.id)).toHaveLength(1);
  });

  it('markReauthenticated setzt reauth_at neu', async () => {
    const user = await createUser();
    const { token, session } = await sessionService.create({ ...base, userId: user.id });
    await getDb()
      .update(sessions)
      .set({ reauthAt: new Date(Date.now() - HOUR) })
      .where(eq(sessions.id, session.id));
    await sessionService.markReauthenticated(session.id);
    near((await sessionService.validate(token))!.reauthAt!, Date.now());
  });
});

describe('Widerruf', () => {
  it('revoke: Session sofort ungültig, Audit-Eintrag auth.session.revoked', async () => {
    const user = await createUser({ email: 'widerruf@example.test' });
    const { token, session } = await sessionService.create({ ...base, userId: user.id });
    const admin = staffActor('superadmin', { displayName: 'Admin' });
    await sessionService.revoke(session.id, { by: admin });

    expect(await sessionService.validate(token)).toBeNull();
    const entry = (await auditActions('auth.session.revoked')).find(
      (row) => row.entityId === session.id,
    );
    expect(entry).toMatchObject({
      entityType: 'session',
      entityLabel: 'widerruf@example.test',
      actorUserId: admin.userId,
      actorLabel: 'Admin',
    });
    // Erneuter Widerruf: wirkungslos, kein zweiter Eintrag.
    await sessionService.revoke(session.id);
    expect(
      (await auditActions('auth.session.revoked')).filter((row) => row.entityId === session.id),
    ).toHaveLength(1);
  });

  it('revokeAllForUser: alle Sessions des Benutzers, optional außer der aktuellen', async () => {
    const user = await createUser();
    const other = await createUser();
    const a = await sessionService.create({ ...base, userId: user.id });
    const b = await sessionService.create({ ...base, userId: user.id });
    const c = await sessionService.create({ ...base, userId: user.id });
    const foreign = await sessionService.create({ ...base, userId: other.id });

    expect(await sessionService.revokeAllForUser(user.id, { exceptSessionId: b.session.id })).toBe(
      2,
    );
    expect(await sessionService.validate(a.token)).toBeNull();
    expect(await sessionService.validate(c.token)).toBeNull();
    expect(await sessionService.validate(b.token)).not.toBeNull();
    expect(await sessionService.validate(foreign.token)).not.toBeNull();

    expect(await sessionService.revokeAllForUser(user.id)).toBe(1);
    expect(await sessionService.validate(b.token)).toBeNull();
    expect(await sessionService.revokeAllForUser(user.id)).toBe(0);

    const entries = (await auditActions('auth.session.revoked')).filter(
      (row) => row.entityType === 'user' && row.entityId === user.id,
    );
    expect(entries.map((row) => row.diff)).toEqual([
      { userId: user.id, sessions: 2 },
      { userId: user.id, sessions: 1 },
    ]);
    expect(entries[0]!.actorType).toBe('system');
  });

  it('revokeAllForCustomer: alle Benutzer des Kunden, sonst niemand', async () => {
    const customerA = await createCustomer();
    const customerB = await createCustomer();
    const a1 = await createUser({ customerId: customerA.id });
    const a2 = await createUser({ customerId: customerA.id });
    const b1 = await createUser({ customerId: customerB.id });
    const staff = await createUser();
    const tokens = {
      a1: (await sessionService.create({ ...base, userId: a1.id })).token,
      a2: (await sessionService.create({ ...base, userId: a2.id })).token,
      b1: (await sessionService.create({ ...base, userId: b1.id })).token,
      staff: (await sessionService.create({ ...base, userId: staff.id })).token,
    };

    expect(await sessionService.revokeAllForCustomer(customerA.id)).toBe(2);
    expect(await sessionService.validate(tokens.a1)).toBeNull();
    expect(await sessionService.validate(tokens.a2)).toBeNull();
    expect(await sessionService.validate(tokens.b1)).not.toBeNull();
    expect(await sessionService.validate(tokens.staff)).not.toBeNull();
    expect(
      (await auditActions('auth.session.revoked')).find(
        (row) => row.entityType === 'customer' && row.entityId === customerA.id,
      ),
    ).toMatchObject({ customerId: customerA.id, diff: { customerId: customerA.id, sessions: 2 } });
  });
});

describe('Liste und Aufräumen', () => {
  it('listForUser: nur laufende, vollständig angemeldete Sessions; aktuelle markiert', async () => {
    const user = await createUser();
    const current = await sessionService.create({ ...base, userId: user.id, userAgent: 'Firefox' });
    const other = await sessionService.create({ ...base, userId: user.id, userAgent: 'Chrome' });
    await sessionService.create({ ...base, stage: 'mfa_pending', userId: user.id });
    const expired = await sessionService.create({ ...base, userId: user.id });
    await getDb()
      .update(sessions)
      .set({ idleExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.id, expired.session.id));

    const list = await sessionService.listForUser(user.id, current.session.id);
    expect(list.map((s) => [s.id, s.current, s.userAgent])).toEqual([
      [current.session.id, true, 'Firefox'],
      [other.session.id, false, 'Chrome'],
    ]);
    expect(list[0]).toMatchObject({ authMethod: 'password', ip: '203.0.113.7' });
    expect(list[0]!.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // Kein Token, kein Hash im DTO.
    expect(Object.keys(list[0]!).sort()).toEqual(
      ['authMethod', 'createdAt', 'current', 'id', 'ip', 'lastSeenAt', 'userAgent'].sort(),
    );
  });

  it('purgeExpired löscht abgelaufene Sessions und lässt laufende stehen', async () => {
    await getDb().delete(sessions);
    const user = await createUser();
    const keep = await sessionService.create({ ...base, userId: user.id });
    const idle = await sessionService.create({ ...base, userId: user.id });
    const absolute = await sessionService.create({ ...base, userId: user.id });
    await getDb()
      .update(sessions)
      .set({ idleExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.id, idle.session.id));
    await getDb()
      .update(sessions)
      .set({ absoluteExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.id, absolute.session.id));

    expect(await sessionService.purgeExpired()).toBe(2);
    expect((await allSessionRows()).map((row) => row.id)).toEqual([keep.session.id]);
    expect(await sessionService.purgeExpired()).toBe(0);
  });

  it('Löschen des Benutzers entfernt seine Sessions (FK ON DELETE CASCADE)', async () => {
    const user = await createUser();
    const { token } = await sessionService.create({ ...base, userId: user.id });
    await getDb().delete(users).where(eq(users.id, user.id));
    expect(await sessionService.validate(token)).toBeNull();
  });
});
