/**
 * AP-08 – Re-Auth bei Gateway-Änderungen gegen die echte Kette aus AP-B1/AP-02:
 * Session in der Datenbank → `authenticateRequest()` → `loadActor()` (Rollen aus
 * `role_assignments`) → `requireRecentAuth()` im Netz-Service.
 */
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { authenticateRequest } from '@/server/auth/context';
import { sessionService } from '@/server/auth/session-service';
import { loadActor } from '@/server/authz/actor';
import type { Actor } from '@/server/authz/types';
import type { NetworkStaffDto } from '@/server/contracts/networks';
import { getDb } from '@/server/db/client';
import { sessions } from '@/server/db/schema';
import { networkService } from '@/server/services/network';
import { prefixService } from '@/server/services/prefix';
import { assignRole, createUser, staffActor } from '@tests/factories';
import { auditFor, expectCode, gatewayRowsOf } from '../prefix/support/helpers';
import { REASON, editFrom, gw, networkInput, settings } from './support';

const meta = { ip: '198.51.100.20', userAgent: 'vitest', requestId: 'reauth-test' };
let userId: number;
let sessionId: number;
let token: string;
let network: NetworkStaffDto;

/** Akteur des „nächsten Requests“ mit diesem Session-Cookie. */
async function actorOfSession(): Promise<Actor> {
  const context = await authenticateRequest(
    { authorization: null, sessionToken: token, devActor: null },
    meta,
  );
  expect(context).not.toBeNull();
  return loadActor(context!);
}

const ageReauth = (minutes: number) =>
  getDb()
    .update(sessions)
    .set({ reauthAt: new Date(Date.now() - minutes * 60_000) })
    .where(eq(sessions.id, sessionId));

beforeAll(async () => {
  const user = await createUser({ displayName: 'Nina Netz' });
  userId = user.id;
  await assignRole(user.id, 'netadmin');
  const created = await sessionService.create({
    userId,
    authMethod: 'password',
    stage: 'active',
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  token = created.token;
  sessionId = created.session.id;

  const setup = staffActor('superadmin');
  await prefixService.createContainer(setup, { cidr: '10.0.0.0/8', status: 'active' });
  network = await networkService.createNetwork(setup, networkInput('10.0.1.0/24'));
});

describe('Gateway-Änderung mit echter Session', () => {
  it('frischer Login: Rollen aus role_assignments, Gateways dürfen geändert werden', async () => {
    const actor = await actorOfSession();
    expect(actor).toMatchObject({ userId, type: 'staff', authMethod: 'password' });
    expect(actor.grants).toEqual([
      { role: 'netadmin', scope: { type: 'global' }, source: 'manual' },
    ]);
    expect(actor.reauthAt).toBeInstanceOf(Date);

    network = await networkService.editNetwork(
      actor,
      network.prefix.id,
      editFrom(network, { reason: REASON, settings: { gateways: [gw('10.0.1.1')] } }),
    );
    expect(network.gateways.map((g) => g.address)).toEqual(['10.0.1.1']);
    const [entry] = await auditFor(network.prefix.id, 'network.gateways.update');
    expect(entry).toMatchObject({
      actorUserId: userId,
      actorLabel: 'Nina Netz',
      actorType: 'user',
      authMethod: 'password',
      ip: meta.ip,
      requestId: meta.requestId,
      reason: REASON,
    });
  });

  it('Anmeldung älter als 15 Minuten ⇒ 401 reauth_required – nur für Gateway-Änderungen', async () => {
    await ageReauth(16);
    const actor = await actorOfSession();

    const change = editFrom(network, {
      settings: { gateways: [gw('10.0.1.1'), gw('10.0.1.2', { role: 'secondary' })] },
    });
    const err = (await expectCode(
      networkService.editNetwork(actor, network.prefix.id, change),
      'reauth_required',
    )) as { status: number; details: unknown };
    expect(err.status).toBe(401);
    expect(err.details).toEqual({ maxAgeMinutes: 15 });
    await expectCode(
      networkService.createNetwork(
        actor,
        networkInput('10.0.2.0/24', {
          reason: REASON,
          settings: settings({ gateways: [gw('10.0.2.1')] }),
        }),
      ),
      'reauth_required',
    );
    expect(await gatewayRowsOf(network.prefix.id)).toHaveLength(1);
    expect(await networkService.previewEdit(actor, network.prefix.id, change)).toMatchObject({
      gatewaysChanged: true,
      requiresReauth: true,
    });

    // Alles andere bleibt mit der alten Anmeldung möglich.
    network = await networkService.editNetwork(
      actor,
      network.prefix.id,
      editFrom(network, { name: 'ohne Step-up' }),
    );
    expect(network.prefix.name).toBe('ohne Step-up');
  });

  it('nach dem Step-up (markReauthenticated) gelingt dieselbe Änderung', async () => {
    await ageReauth(14);
    expect((await actorOfSession()).reauthAt!.getTime()).toBeLessThan(Date.now() - 13 * 60_000);
    // Innerhalb des Fensters: erlaubt.
    await networkService.previewEdit(await actorOfSession(), network.prefix.id, editFrom(network));

    await ageReauth(60);
    const stale = await actorOfSession();
    const change = editFrom(network, {
      settings: { gateways: [gw('10.0.1.1'), gw('10.0.1.2', { role: 'secondary' })] },
    });
    await expectCode(
      networkService.editNetwork(stale, network.prefix.id, change),
      'reauth_required',
    );

    await sessionService.markReauthenticated(sessionId);
    const fresh = await actorOfSession();
    const updated = await networkService.editNetwork(fresh, network.prefix.id, change);
    expect(updated.gateways.map((g) => g.address)).toEqual(['10.0.1.1', '10.0.1.2']);
  });

  it('ohne Rolle (Zuweisung entzogen) verliert dieselbe Session jedes Recht am Netz', async () => {
    const { roleAssignments } = await import('@/server/db/schema');
    await getDb().delete(roleAssignments).where(eq(roleAssignments.userId, userId));
    const actor = await actorOfSession();
    expect(actor.grants).toEqual([]);
    await expectCode(networkService.get(actor, network.prefix.id), 'not_found');
    await expectCode(
      networkService.editNetwork(actor, network.prefix.id, editFrom(network, { name: 'x' })),
      'not_found',
    );
  });
});
