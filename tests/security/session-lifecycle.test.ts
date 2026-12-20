/**
 * Sessions nach Rollenentzug, Sperre und Löschung (AP-17): Rechte hängen an der Datenbank, nicht
 * an der Session. Wer eine Rolle verliert, gesperrt oder gelöscht wird, kann mit dem Cookie, das
 * er noch besitzt, ab dem nächsten Request nichts mehr tun, was er nicht mehr darf.
 */
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { sessionService } from '@/server/auth/session-service';
import { getDb } from '@/server/db/client';
import { roleAssignments, sessions, users } from '@/server/db/schema';
import {
  type AnyAction,
  type Subject,
  action,
  actionCode,
  api,
  createSubject,
  newSession,
} from './support/harness';
import { type World, createWorld } from './support/world';

vi.mock('next/headers', async () =>
  (await import('../integration/auth/support')).nextHeadersMock(),
);

let world: World;
let siteCounter = 0;

/** Schreibender Request, den Netzadmins dürfen und Leser nicht. */
const createSite = (subject: Subject) =>
  api(subject, 'POST', '/v1/sites', {
    body: { code: `S${String(++siteCounter).padStart(3, '0')}`, name: `Standort ${siteCounter}` },
  });

const setRoles = (target: Subject, roles: unknown[]) =>
  api(world.subjects.sa, 'PUT', `/v1/users/${target.userId}/roles`, { body: { roles } });

beforeAll(async () => {
  world = await createWorld();
});

describe('Rollenentzug wirkt sofort – mit derselben Session', () => {
  it('Netzadmin → Leser: Schreiben wird 403 (oder die Session endet), Lesen bleibt', async () => {
    const user = await createSubject({ label: 'wird herabgestuft', role: 'netadmin' });
    expect((await createSite(user)).status).toBe(201);

    const res = await setRoles(user, [{ role: 'readonly', scope: { type: 'global' } }]);
    expect(res.status, res.text).toBe(200);

    const write = await createSite(user);
    expect([401, 403], write.text).toContain(write.status);
    const read = await api(user, 'GET', '/v1/sites');
    expect([200, 401]).toContain(read.status);
    // Auch „Netz bearbeiten“ und der Server-Action-Weg sind zu.
    const edit = (await import('@/app/(staff)/networks/[id]/edit/actions')) as Record<
      string,
      AnyAction
    >;
    const viaAction = await action(user, edit.editNetworkAction!, { id: world.netA.id });
    expect(['forbidden', 'unauthenticated']).toContain(actionCode(viaAction));
  });

  it('alle Rollen entzogen: angemeldet, aber ohne Rechte und ohne Daten', async () => {
    const user = await createSubject({ label: 'verliert alles', role: 'superadmin' });
    expect((await api(user, 'GET', '/v1/users')).status).toBe(200);

    expect((await setRoles(user, [])).status).toBe(200);
    for (const [method, path] of [
      ['GET', '/v1/users'],
      ['GET', '/v1/prefixes'],
      ['GET', '/v1/audit'],
      ['GET', '/v1/export/addresses.csv'],
      ['GET', '/admin/system/version'],
      ['POST', '/v1/sites'],
    ] as const) {
      const res = await api(user, method, path, { body: method === 'POST' ? {} : undefined });
      expect([401, 403], `${method} ${path}: ${res.text.slice(0, 120)}`).toContain(res.status);
    }
  });

  it('Standort-Scope entzogen bzw. gewechselt: Objekte des alten Standorts sind zu', async () => {
    const user = await createSubject({
      label: 'wechselt den Standort',
      role: 'operator',
      siteId: world.siteA.id,
    });
    const own = await api(user, 'GET', `/v1/networks/${world.netA.id}`);
    expect(own.status).toBe(200);

    const res = await setRoles(user, [
      { role: 'operator', scope: { type: 'site', siteId: world.siteB.id } },
    ]);
    expect(res.status, res.text).toBe(200);
    const after = await api(user, 'GET', `/v1/networks/${world.netA.id}`);
    expect([401, 403, 404]).toContain(after.status);
  });

  it('Kunde-Admin → Kunde-Benutzer (Portal): Benutzerverwaltung ist sofort zu', async () => {
    const admin = await createSubject({
      label: 'zweiter Admin von A',
      role: 'customer_admin',
      customerId: world.customerA.id,
    });
    const before = await api(admin, 'GET', `/v1/customers/${world.customerA.id}/users`);
    expect(before.status).toBe(200);

    const portal = (await import('@/app/(portal)/portal/users/actions')) as Record<
      string,
      AnyAction
    >;
    const changed = await action(world.subjects.aAdmin, portal.setPortalUserRoleAction!, {
      userId: admin.userId,
      role: 'customer_user',
    });
    expect(changed.ok, JSON.stringify(changed)).toBe(true);

    const after = await api(admin, 'GET', `/v1/customers/${world.customerA.id}/users`);
    expect([401, 403]).toContain(after.status);
  });

  it('eine direkt in der Datenbank gelöschte Rolle zählt ebenfalls (kein Cache)', async () => {
    const user = await createSubject({ label: 'Rolle per SQL entfernt', role: 'netadmin' });
    expect((await createSite(user)).status).toBe(201);
    await getDb().delete(roleAssignments).where(eq(roleAssignments.userId, user.userId));
    expect((await createSite(user)).status).toBe(403);
  });
});

describe('Sperren und Löschen beendet die Session', () => {
  it('Benutzer gesperrt: 401 mit dem alten Cookie; alle Sessions sind widerrufen', async () => {
    const user = await createSubject({ label: 'wird gesperrt', role: 'operator' });
    const second = await newSession(user);
    expect((await api(user, 'GET', '/v1/me')).status).toBe(200);

    const res = await api(world.subjects.sa, 'PATCH', `/v1/users/${user.userId}`, {
      body: { status: 'disabled' },
    });
    expect(res.status, res.text).toBe(200);

    for (const session of [user, second]) {
      const me = await api(session, 'GET', '/v1/me');
      expect(me.status).toBe(401);
      expect(await sessionService.validate(session.sessionToken!)).toBeNull();
    }
    const rows = await getDb().select().from(sessions).where(eq(sessions.userId, user.userId));
    // Widerrufene Sessions werden gelöscht – es bleibt keine Zeile, die wieder aufleben könnte.
    expect(rows).toEqual([]);

    // Wieder aktiviert: Die alten Cookies leben nicht wieder auf.
    const reactivated = await api(world.subjects.sa, 'PATCH', `/v1/users/${user.userId}`, {
      body: { status: 'active' },
    });
    expect(reactivated.status).toBe(200);
    expect((await api(user, 'GET', '/v1/me')).status).toBe(401);
  });

  it('Kunde-Admin sperrt einen Benutzer seines Kunden: dessen Session endet', async () => {
    const victim = await createSubject({
      label: 'Kundenbenutzer wird gesperrt',
      role: 'customer_user',
      customerId: world.customerA.id,
    });
    expect((await api(victim, 'GET', '/v1/prefixes')).status).toBe(200);
    const portal = (await import('@/app/(portal)/portal/users/actions')) as Record<
      string,
      AnyAction
    >;
    const result = await action(world.subjects.aAdmin, portal.setPortalUserStatusAction!, {
      userId: victim.userId,
      status: 'disabled',
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect((await api(victim, 'GET', '/v1/prefixes')).status).toBe(401);
  });

  it('Benutzer gelöscht: 401', async () => {
    const user = await createSubject({ label: 'wird gelöscht', role: 'readonly' });
    expect((await api(user, 'GET', '/v1/me')).status).toBe(200);
    const res = await api(world.subjects.sa, 'DELETE', `/v1/users/${user.userId}`);
    expect(res.status, res.text).toBeLessThan(300);
    expect((await api(user, 'GET', '/v1/me')).status).toBe(401);
  });

  it('Kunde gesperrt (suspended): alle Logins dieses Mandanten enden, andere bleiben', async () => {
    const { bAdmin, bUser, aUser, sa } = world.subjects;
    expect((await api(bAdmin, 'GET', '/v1/prefixes')).status).toBe(200);
    const res = await api(sa, 'PATCH', `/v1/customers/${world.customerB.id}`, {
      body: { status: 'suspended' },
    });
    expect(res.status, res.text).toBe(200);
    expect((await api(bAdmin, 'GET', '/v1/prefixes')).status).toBe(401);
    expect((await api(bUser, 'GET', '/v1/me')).status).toBe(401);
    expect((await api(aUser, 'GET', '/v1/me')).status).toBe(200);
  });

  it('Kunde gelöscht: die Sessions seiner Benutzer sind wertlos', async () => {
    const { sa } = world.subjects;
    const created = await api(sa, 'POST', '/v1/customers', {
      body: { customerNo: 'K-WEG', name: 'Wird gelöscht GmbH' },
    });
    expect(created.status, created.text).toBe(201);
    const customerId = (created.json as { id: number }).id;
    const user = await createSubject({
      label: 'Benutzer eines gelöschten Kunden',
      role: 'customer_admin',
      customerId,
    });
    expect((await api(user, 'GET', '/v1/me')).status).toBe(200);
    const deleted = await api(sa, 'DELETE', `/v1/customers/${customerId}`);
    expect(deleted.status, deleted.text).toBeLessThan(300);
    const after = await api(user, 'GET', '/v1/prefixes');
    expect([401, 403]).toContain(after.status);
  });
});

describe('Session-Zustände', () => {
  it('halbfertige Anmeldung (zweiter Faktor steht aus) gilt als nicht angemeldet', async () => {
    const user = await createSubject({ label: '2FA ausstehend', role: 'superadmin' });
    const { token, session } = await sessionService.create({
      userId: user.userId,
      authMethod: 'password',
      stage: 'mfa_pending',
      ip: '203.0.113.30',
      userAgent: 'security-suite',
    });
    const pending: Subject = { ...user, sessionToken: token, sessionId: session.id };
    expect((await api(pending, 'GET', '/v1/me')).status).toBe(401);
    expect((await api(pending, 'GET', '/v1/users')).status).toBe(401);
  });

  it('widerrufene, abgelaufene und erfundene Cookies: 401', async () => {
    const user = await createSubject({ label: 'Session-Varianten', role: 'readonly' });
    const revoked = await newSession(user);
    await sessionService.revoke(revoked.sessionId!);
    expect((await api(revoked, 'GET', '/v1/me')).status).toBe(401);

    const expired = await newSession(user);
    await getDb()
      .update(sessions)
      .set({ absoluteExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.id, expired.sessionId!));
    expect((await api(expired, 'GET', '/v1/me')).status).toBe(401);

    const idle = await newSession(user);
    await getDb()
      .update(sessions)
      .set({ idleExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.id, idle.sessionId!));
    expect((await api(idle, 'GET', '/v1/me')).status).toBe(401);

    for (const forged of [
      '',
      'x',
      'A'.repeat(43),
      String(user.sessionId),
      `${user.sessionToken}x`,
    ]) {
      const res = await api({ ...user, sessionToken: forged }, 'GET', '/v1/me');
      expect(res.status, JSON.stringify(forged)).toBe(401);
    }
  });

  it('in der Datenbank steht nur der Hash des Session-Tokens', async () => {
    const user = await createSubject({ label: 'Hash', role: 'readonly' });
    const rows = await getDb().select().from(sessions).where(eq(sessions.userId, user.userId));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(user.sessionToken);
    const [row] = await getDb().select().from(users).where(eq(users.id, user.userId));
    expect(JSON.stringify(row)).not.toContain(user.sessionToken);
  });
});
