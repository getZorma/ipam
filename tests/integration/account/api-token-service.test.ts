/**
 * AP-B3 – API-Tokens: Format, nur Hash, Klartext einmalig, Ablauf, Widerruf, Re-Auth,
 * Scopes (Schnittmenge, token-gesperrte Rechte), deaktivierter Benutzer ⇒ Token tot.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

const { apiTokenService } = await import('@/server/auth/api-token-service');
const { getDb } = await import('@/server/db/client');
const { apiTokens, auditLog, customers, users } = await import('@/server/db/schema');
const { createCustomer, createUser, customerActor, staffActor } = await import('@tests/factories');

const meta = { ip: '192.0.2.77', userAgent: 'curl', requestId: 'api-token-test' };

async function tokenFor(role: 'operator' | 'readonly' = 'operator') {
  const user = await createUser();
  const actor = staffActor(role, { userId: user.id });
  const created = await apiTokenService.create(actor, {
    name: 'CI',
    scopes: [],
    readOnly: false,
    expiresInDays: 30,
  });
  return { user, actor, ...created };
}

describe('API-Token anlegen', () => {
  it('Format, Klartext einmalig, in der DB nur Hash, Audit', async () => {
    const { user, token, dto } = await tokenFor();
    expect(token).toMatch(/^ipam_pat_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
    expect(dto.prefix).toBe(token.slice(0, 'ipam_pat_'.length + 16));
    const secret = token.slice(dto.prefix.length + 1);
    const [row] = await getDb().select().from(apiTokens).where(eq(apiTokens.userId, user.id));
    expect(row!.tokenHash.toString('base64url')).not.toBe(secret);
    expect(JSON.stringify(row)).not.toContain(secret);
    const list = await apiTokenService.list(staffActor('operator', { userId: user.id }));
    expect(JSON.stringify(list)).not.toContain(secret);
    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'auth.token.created'));
    expect(JSON.stringify(entry)).not.toContain(secret);
  });

  it('verlangt Re-Auth ≤ 5 min und eine Session (kein Token legt Tokens an)', async () => {
    const actor = staffActor('operator', { reauthAt: new Date(Date.now() - 10 * 60_000) });
    const input = { name: 'x', scopes: [], readOnly: false, expiresInDays: 1 };
    await expect(apiTokenService.create(actor, input)).rejects.toMatchObject({
      code: 'reauth_required',
    });
    await expect(
      apiTokenService.create({ ...staffActor('operator'), authMethod: 'api_token' }, input),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('Scopes: nur bekannte, nicht token-gesperrte und selbst gehaltene Rechte', async () => {
    const actor = staffActor('readonly');
    const create = (scopes: string[]) =>
      apiTokenService.create(actor, { name: 'x', scopes, readOnly: false, expiresInDays: 1 });
    await expect(create(['gibt.es.nicht'])).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(create(['system.settings'])).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(create(['prefix.write'])).rejects.toMatchObject({ code: 'validation_failed' });
    const ok = await apiTokenService.create(
      staffActor('readonly', { userId: (await createUser()).id }),
      {
        name: 'lesen',
        scopes: ['prefix.read', 'prefix.read'],
        readOnly: true,
        expiresInDays: 365,
      },
    );
    expect(ok.dto.scopes).toEqual(['prefix.read']);
  });
});

describe('API-Token prüfen', () => {
  it('liefert den Auth-Kontext mit Scopes; aktualisiert last_used', async () => {
    const user = await createUser({ displayName: 'Token-Nutzer', locale: 'en' });
    const created = await apiTokenService.create(staffActor('operator', { userId: user.id }), {
      name: 'scoped',
      scopes: ['address.read', 'address.write'],
      readOnly: true,
      expiresInDays: 7,
    });
    const context = await apiTokenService.authenticate(`Bearer ${created.token}`, meta);
    expect(context).toMatchObject({
      userId: user.id,
      userType: 'staff',
      customerId: null,
      displayName: 'Token-Nutzer',
      locale: 'en',
      authMethod: 'api_token',
      sessionId: null,
      reauthAt: null,
      tokenScopes: ['address.read', 'address.write'],
      readOnlyToken: true,
      ip: '192.0.2.77',
    });
    const [row] = await getDb().select().from(apiTokens).where(eq(apiTokens.id, created.dto.id));
    expect(row!.lastUsedAt).toBeInstanceOf(Date);
    expect(row!.lastUsedIp).toBe('192.0.2.77');
  });

  it('falsches Secret, Unsinn, abgelaufen, widerrufen ⇒ null', async () => {
    const { actor, token, dto } = await tokenFor();
    const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect(await apiTokenService.authenticate(tampered, meta)).toBeNull();
    expect(await apiTokenService.authenticate('ipam_pat_xyz', meta)).toBeNull();
    expect(await apiTokenService.authenticate('', meta)).toBeNull();

    expect(await apiTokenService.authenticate(token, meta)).not.toBeNull();
    await getDb()
      .update(apiTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(apiTokens.id, dto.id));
    expect(await apiTokenService.authenticate(token, meta)).toBeNull();
    await getDb()
      .update(apiTokens)
      .set({ expiresAt: new Date(Date.now() + 86_400_000) })
      .where(eq(apiTokens.id, dto.id));

    await apiTokenService.revoke(actor, dto.id);
    expect(await apiTokenService.authenticate(token, meta)).toBeNull();
    expect((await apiTokenService.list(actor))[0]!.revokedAt).not.toBeNull();
    await expect(apiTokenService.revoke(actor, dto.id)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('fremde Tokens lassen sich nicht widerrufen (404)', async () => {
    const { dto } = await tokenFor();
    await expect(apiTokenService.revoke(staffActor('superadmin'), dto.id)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('deaktivierter Benutzer bzw. gesperrter Kunde ⇒ Token tot', async () => {
    const { user, token } = await tokenFor();
    await getDb().update(users).set({ status: 'disabled' }).where(eq(users.id, user.id));
    expect(await apiTokenService.authenticate(token, meta)).toBeNull();

    const customer = await createCustomer();
    const kunde = await createUser({ customerId: customer.id });
    const { token: kundenToken } = await apiTokenService.create(
      customerActor('customer_user', customer.id, { userId: kunde.id }),
      { name: 'portal', scopes: [], readOnly: false, expiresInDays: 30 },
    );
    expect(await apiTokenService.authenticate(kundenToken, meta)).toMatchObject({
      userType: 'customer',
      customerId: customer.id,
    });
    await getDb()
      .update(customers)
      .set({ status: 'suspended' })
      .where(eq(customers.id, customer.id));
    expect(await apiTokenService.authenticate(kundenToken, meta)).toBeNull();
  });
});
