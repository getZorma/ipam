/**
 * AP-B3 – Einladung, Passwort-Reset, Passwortwechsel, E-Mail-Änderung.
 * Mails laufen echt über SMTP an Mailpit (SMTP_SECURITY=none); AP-B1-Dienste sind gemockt.
 */
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.APP_ENCRYPTION_KEY ??= 'test-encryption-key-0123456789-abcdefghijklmnop';
const SMTP = {
  SMTP_HOST: process.env.TEST_SMTP_HOST ?? '127.0.0.1',
  SMTP_PORT: process.env.TEST_SMTP_PORT ?? '1027',
  SMTP_SECURITY: 'none',
  SMTP_FROM: 'Zorma IPAM <ipam@example.test>',
};
Object.assign(process.env, SMTP);

vi.mock('@/server/auth/entra/cookies', () => ({
  setSessionCookie: vi.fn(async () => {}),
  OIDC_STATE_MAX_AGE_SECONDS: 600,
}));
vi.mock('@/server/auth/entra/current-session', () => ({ currentSession: vi.fn(async () => null) }));
vi.mock('@/server/auth/session-service', () => ({
  sessionService: {
    create: vi.fn(async (input: { userId: number }) => ({
      token: `session-${input.userId}`,
      session: { id: 500, userId: input.userId, absoluteExpiresAt: new Date(Date.now() + 3600e3) },
    })),
    rotate: vi.fn(async () => ({
      token: 'rotated',
      session: { id: 500, absoluteExpiresAt: new Date(Date.now() + 3600e3) },
    })),
    revokeAllForUser: vi.fn(async () => 0),
    listForUser: vi.fn(async () => []),
    revoke: vi.fn(async () => {}),
  },
}));
vi.mock('@/server/auth/password-service', () => ({
  passwordService: {
    hash: vi.fn(async (password: string) => `test-hash:${password}`),
    verify: vi.fn(
      async (hash: string | null, password: string) => hash === `test-hash:${password}`,
    ),
    needsRehash: () => false,
    checkPolicy: vi.fn(async (password: string) => (password.length < 12 ? ['too_short'] : [])),
  },
}));

const { accountService } = await import('@/server/auth/account-service');
const { totpService } = await import('@/server/auth/totp-service');
const { sessionService } = await import('@/server/auth/session-service');
const { setSessionCookie } = await import('@/server/auth/entra/cookies');
const { currentSession } = await import('@/server/auth/entra/current-session');
const { resetEnvCache } = await import('@/server/config/env');
const { getDb } = await import('@/server/db/client');
const { auditLog, userTokens, users } = await import('@/server/db/schema');
const { createCustomer, createUser, staffActor } = await import('@tests/factories');
const { linkToken, mailpitReachable, mailsTo, meta, unique } = await import('./helpers');
const { generate } = await import('otplib');

const mailpit = await mailpitReachable();

function withoutSmtp<T>(fn: () => Promise<T>): Promise<T> {
  delete process.env.SMTP_HOST;
  resetEnvCache();
  return fn().finally(() => {
    Object.assign(process.env, SMTP);
    resetEnvCache();
  });
}

async function userRow(id: number) {
  const [row] = await getDb().select().from(users).where(eq(users.id, id));
  return row!;
}

async function inviteToken(userId: number): Promise<string> {
  const result = await withoutSmtp(() => accountService.createInvite(userId, null));
  return result.inviteLink!.split('/invite/')[1]!;
}

beforeEach(() => {
  vi.mocked(sessionService.create).mockClear();
  vi.mocked(sessionService.revokeAllForUser).mockClear();
  vi.mocked(sessionService.rotate).mockClear();
  vi.mocked(currentSession).mockResolvedValue(null);
});

describe('Einladung', () => {
  it('ohne SMTP: Link für den Einladenden, nur Hash in der DB, Audit user.invited', async () => {
    const admin = await createUser({ displayName: 'Admin Anna' });
    const user = await createUser({ status: 'invited', email: unique('invite-nosmtp') });
    const result = await withoutSmtp(() => accountService.createInvite(user.id, admin.id));
    expect(result.mailed).toBe(false);
    expect(result.inviteLink).toMatch(/^http:\/\/localhost:3000\/invite\/[A-Za-z0-9_-]{43}$/);
    const days = (result.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThanOrEqual(7);

    const token = result.inviteLink!.split('/invite/')[1]!;
    const rows = await getDb().select().from(userTokens).where(eq(userTokens.userId, user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash.toString('hex')).not.toContain(Buffer.from(token).toString('hex'));
    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'user.invited'));
    expect(entry).toMatchObject({ actorUserId: admin.id, entityId: user.id });
  });

  it.skipIf(!mailpit)(
    'mit SMTP: Mail mit Link; annehmen aktiviert das Konto und meldet an',
    async () => {
      const email = unique('invite');
      const user = await createUser({ status: 'invited', email, displayName: 'Ina Invite' });
      const result = await accountService.createInvite(user.id, null);
      expect(result).toMatchObject({ mailed: true, inviteLink: null });

      const [mail] = await mailsTo(email);
      expect(mail!.subject).toBe('Einladung zu Zorma IPAM');
      expect(mail!.text).toContain('Hallo Ina Invite');
      const token = linkToken(mail!.text, '/invite');

      expect(await accountService.peekToken(token, 'invite')).toEqual({
        email,
        displayName: 'Ina Invite',
      });
      expect(await accountService.peekToken(token, 'password_reset')).toBeNull();

      const login = await accountService.acceptInvite(
        { token, password: 'ein-gutes-passwort' },
        meta,
      );
      expect(login).toEqual({ status: 'ok', redirectTo: '/' });
      const row = await userRow(user.id);
      expect(row).toMatchObject({ status: 'active', passwordHash: 'test-hash:ein-gutes-passwort' });
      expect(row.passwordChangedAt).toBeInstanceOf(Date);
      expect(sessionService.create).toHaveBeenCalledWith(
        expect.objectContaining({ userId: user.id, authMethod: 'password', stage: 'active' }),
      );
      expect(setSessionCookie).toHaveBeenCalledWith(`session-${user.id}`, expect.any(Date));

      // Einmaligkeit
      await expect(
        accountService.acceptInvite({ token, password: 'noch-ein-passwort' }, meta),
      ).rejects.toMatchObject({ code: 'not_found' });
      expect(await accountService.peekToken(token, 'invite')).toBeNull();
    },
  );

  it('neue Einladung entwertet die alte; abgelaufene Einladung gilt nicht', async () => {
    const user = await createUser({ status: 'invited', email: unique('invite-twice') });
    const first = await inviteToken(user.id);
    const second = await inviteToken(user.id);
    expect(await accountService.peekToken(first, 'invite')).toBeNull();
    expect(await accountService.peekToken(second, 'invite')).not.toBeNull();

    await getDb()
      .update(userTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(userTokens.userId, user.id));
    await expect(
      accountService.acceptInvite({ token: second, password: 'ein-gutes-passwort' }, meta),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('Passwort-Richtlinie: Fehler lässt das Token gültig', async () => {
    const user = await createUser({ status: 'invited', email: unique('invite-policy') });
    const token = await inviteToken(user.id);
    await expect(
      accountService.acceptInvite({ token, password: 'kurz' }, meta),
    ).rejects.toMatchObject({
      code: 'validation_failed',
      issues: [{ path: 'password', code: 'too_short' }],
    });
    expect(await accountService.peekToken(token, 'invite')).not.toBeNull();
  });

  it('parallele Annahme: genau ein Erfolg', async () => {
    const user = await createUser({ status: 'invited', email: unique('invite-race') });
    const token = await inviteToken(user.id);
    const results = await Promise.allSettled([
      accountService.acceptInvite({ token, password: 'passwort-eins-1234' }, meta),
      accountService.acceptInvite({ token, password: 'passwort-zwei-1234' }, meta),
      accountService.acceptInvite({ token, password: 'passwort-drei-1234' }, meta),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
  });

  it('deaktiviertes Konto oder gesperrter Kunde: Einladung ungültig', async () => {
    const user = await createUser({ status: 'invited', email: unique('invite-disabled') });
    const token = await inviteToken(user.id);
    await getDb().update(users).set({ status: 'disabled' }).where(eq(users.id, user.id));
    expect(await accountService.peekToken(token, 'invite')).toBeNull();
    await expect(accountService.createInvite(user.id, null)).rejects.toMatchObject({
      code: 'conflict',
    });

    const customer = await createCustomer({ status: 'suspended' });
    const kunde = await createUser({
      customerId: customer.id,
      status: 'invited',
      email: unique('invite-suspended'),
    });
    expect(await accountService.peekToken(await inviteToken(kunde.id), 'invite')).toBeNull();
  });

  it('erzwungene 2FA: nach Annahme mfa_setup_required', async () => {
    const customer = await createCustomer({ require2fa: true });
    const kunde = await createUser({
      customerId: customer.id,
      status: 'invited',
      email: unique('invite-2fa'),
    });
    const token = await inviteToken(kunde.id);
    expect(
      await accountService.acceptInvite({ token, password: 'ein-gutes-passwort' }, meta),
    ).toEqual({ status: 'mfa_setup_required' });
  });
});

describe.skipIf(!mailpit)('Passwort-Reset', () => {
  it('unbekannte Adresse: gleiche Antwort, keine Mail', async () => {
    const email = unique('reset-unknown');
    await expect(accountService.requestPasswordReset(email, meta)).resolves.toBeUndefined();
    expect(await mailsTo(email, { timeoutMs: 600, min: 1 })).toEqual([]);
  });

  it('Konto ohne lokales Passwort (nur Entra): keine Reset-Mail', async () => {
    const email = unique('reset-entra');
    await createUser({ email, passwordHash: null });
    await accountService.requestPasswordReset(email, meta);
    expect(await mailsTo(email, { timeoutMs: 600 })).toEqual([]);
  });

  it('Reset: 30 min, einmalig, beendet Sessions und offene Tokens, 2FA bleibt', async () => {
    const email = unique('reset');
    const user = await createUser({ email, passwordHash: 'test-hash:altes-passwort-123' });
    // offene Einladung + aktive 2FA
    const openInvite = await inviteToken(user.id);
    const actor = staffActor('operator', { userId: user.id });
    const setup = await totpService.beginSetup(actor);
    await totpService.confirmSetup(actor, await generate({ secret: setup.secret }));

    await accountService.requestPasswordReset(email.toUpperCase(), meta);
    const [mail] = await mailsTo(email);
    expect(mail!.subject).toContain('Passwort zurücksetzen');
    const token = linkToken(mail!.text, '/reset-password');

    const [stored] = await getDb()
      .select()
      .from(userTokens)
      .where(and(eq(userTokens.userId, user.id), eq(userTokens.type, 'password_reset')));
    const minutes = (stored!.expiresAt.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(29);
    expect(minutes).toBeLessThanOrEqual(30);

    await accountService.resetPassword({ token, password: 'neues-passwort-456' }, meta);
    expect((await userRow(user.id)).passwordHash).toBe('test-hash:neues-passwort-456');
    expect(sessionService.revokeAllForUser).toHaveBeenCalledWith(user.id);
    await expect(
      accountService.resetPassword({ token, password: 'drittes-passwort-789' }, meta),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(await accountService.peekToken(openInvite, 'invite')).toBeNull();
    expect((await totpService.status(user.id)).enabled).toBe(true);

    const notices = await mailsTo(email, { min: 2 });
    expect(notices.map((m) => m.subject)).toContain('Ihr Passwort wurde geändert – Zorma IPAM');
  });

  it('abgelaufenes Reset-Token gilt nicht', async () => {
    const email = unique('reset-expired');
    const user = await createUser({ email, passwordHash: 'test-hash:altes-passwort-123' });
    await accountService.requestPasswordReset(email, meta);
    const token = linkToken((await mailsTo(email))[0]!.text, '/reset-password');
    await getDb()
      .update(userTokens)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(userTokens.userId, user.id));
    await expect(
      accountService.resetPassword({ token, password: 'neues-passwort-456' }, meta),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('Passwortwechsel', () => {
  it('prüft das aktuelle Passwort, beendet andere Sessions, rotiert die eigene', async () => {
    const user = await createUser({
      email: unique('change'),
      passwordHash: 'test-hash:altes-passwort-123',
    });
    const actor = staffActor('operator', { userId: user.id });
    vi.mocked(currentSession).mockResolvedValue({
      userId: user.id,
      sessionId: 321,
      authMethod: 'password',
      actor,
    });
    await expect(
      accountService.changePassword(actor, {
        currentPassword: 'falsch',
        newPassword: 'neues-passwort-456',
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await accountService.changePassword(actor, {
      currentPassword: 'altes-passwort-123',
      newPassword: 'neues-passwort-456',
    });
    expect((await userRow(user.id)).passwordHash).toBe('test-hash:neues-passwort-456');
    expect(sessionService.revokeAllForUser).toHaveBeenCalledWith(user.id, {
      exceptSessionId: 321,
    });
    expect(sessionService.rotate).toHaveBeenCalledWith(321);
    expect(setSessionCookie).toHaveBeenCalledWith('rotated', expect.any(Date));
  });

  it('API-Token und Konten ohne Passwort', async () => {
    const user = await createUser({ email: unique('change-entra'), passwordHash: null });
    const actor = staffActor('operator', { userId: user.id });
    await expect(
      accountService.changePassword(actor, { currentPassword: 'x', newPassword: 'y'.repeat(12) }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      accountService.changePassword(
        { ...actor, authMethod: 'api_token' },
        { currentPassword: 'x', newPassword: 'y'.repeat(12) },
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe.skipIf(!mailpit)('E-Mail-Änderung', () => {
  it('Bestätigung an die neue Adresse, einmalig, Hinweis an die alte', async () => {
    const oldEmail = unique('email-old');
    const newEmail = unique('email-new');
    const user = await createUser({ email: oldEmail });
    const actor = staffActor('operator', { userId: user.id });

    await expect(
      accountService.requestEmailChange({ ...actor, reauthAt: null }, newEmail),
    ).rejects.toMatchObject({ code: 'reauth_required' });
    const taken = await createUser({ email: unique('email-taken') });
    await expect(accountService.requestEmailChange(actor, taken.email)).rejects.toMatchObject({
      code: 'duplicate',
    });

    await accountService.requestEmailChange(actor, newEmail);
    expect((await userRow(user.id)).email).toBe(oldEmail);
    const token = linkToken((await mailsTo(newEmail))[0]!.text, '/account/security/email');
    await accountService.confirmEmailChange(token);
    expect((await userRow(user.id)).email).toBe(newEmail);
    await expect(accountService.confirmEmailChange(token)).rejects.toMatchObject({
      code: 'not_found',
    });
    const notice = await mailsTo(oldEmail);
    expect(notice[0]!.subject).toBe('E-Mail-Adresse geändert – Zorma IPAM');
  });

  it('ohne SMTP nicht möglich', async () => {
    const user = await createUser({ email: unique('email-nosmtp') });
    await expect(
      withoutSmtp(() =>
        accountService.requestEmailChange(staffActor('operator', { userId: user.id }), unique('x')),
      ),
    ).rejects.toMatchObject({ code: 'upstream_unavailable' });
  });
});
