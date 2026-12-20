/**
 * AP-B3 – TOTP-2FA: optional, erzwingbar, verschlüsselt, Replay-Schutz, Recovery-Codes.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

process.env.APP_ENCRYPTION_KEY ??= 'test-encryption-key-0123456789-abcdefghijklmnop';

const { totpService } = await import('@/server/auth/totp-service');
const { getDb } = await import('@/server/db/client');
const { auditLog, userTotp } = await import('@/server/db/schema');
const { systemStateService } = await import('@/server/services/system-state');
const { createCustomer, createUser, customerActor, staffActor } = await import('@tests/factories');
const { generate } = await import('otplib');

async function enrolled(options: { customerId?: number } = {}) {
  const user = await createUser({ customerId: options.customerId });
  const actor = options.customerId
    ? customerActor('customer_user', options.customerId, { userId: user.id })
    : staffActor('operator', { userId: user.id });
  const setup = await totpService.beginSetup(actor);
  const { recoveryCodes } = await totpService.confirmSetup(
    actor,
    await generate({ secret: setup.secret }),
  );
  return { user, actor, secret: setup.secret, recoveryCodes };
}

/** Code des nächsten Zeitschritts (innerhalb der Toleranz ±30 s gültig). */
const nextCode = (secret: string, offsetSteps = 1) =>
  generate({ secret, epoch: Math.floor(Date.now() / 1000) + offsetSteps * 30 });

describe('TOTP-Einrichtung', () => {
  it('optional: Standard aus; Secret verschlüsselt; Bestätigung mit Code', async () => {
    const user = await createUser();
    const actor = staffActor('readonly', { userId: user.id });
    expect(await totpService.status(user.id)).toEqual({
      enabled: false,
      confirmedAt: null,
      recoveryCodesLeft: 0,
      required: false,
    });

    const setup = await totpService.beginSetup(actor);
    expect(setup.otpauthUri).toMatch(/^otpauth:\/\/totp\/Zorma%20IPAM:/);
    expect(setup.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    const [row] = await getDb().select().from(userTotp).where(eq(userTotp.userId, user.id));
    expect(row!.secretEnc).not.toContain(setup.secret);
    expect(row!.confirmedAt).toBeNull();
    // Unbestätigt zählt nicht
    expect((await totpService.status(user.id)).enabled).toBe(false);
    expect(await totpService.verify(user.id, await generate({ secret: setup.secret }))).toEqual({
      ok: false,
      usedRecoveryCode: false,
    });

    await expect(totpService.confirmSetup(actor, '000000')).rejects.toMatchObject({
      code: 'validation_failed',
    });
    const { recoveryCodes } = await totpService.confirmSetup(
      actor,
      await generate({ secret: setup.secret }),
    );
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    expect(await totpService.status(user.id)).toMatchObject({
      enabled: true,
      recoveryCodesLeft: 10,
    });
    await expect(totpService.beginSetup(actor)).rejects.toMatchObject({ code: 'conflict' });
    const [entry] = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'auth.2fa.enabled'));
    expect(entry).toMatchObject({ actorUserId: user.id });
  });
});

describe('TOTP-Prüfung', () => {
  it('Replay-Schutz: derselbe Code nur einmal; Code der Einrichtung nicht erneut', async () => {
    const { user, secret } = await enrolled();
    expect(await totpService.verify(user.id, await generate({ secret }))).toMatchObject({
      ok: false,
    });
    const code = await nextCode(secret);
    expect(await totpService.verify(user.id, code)).toEqual({ ok: true, usedRecoveryCode: false });
    expect(await totpService.verify(user.id, code)).toEqual({
      ok: false,
      usedRecoveryCode: false,
    });
    // Älterer Zeitschritt nach einem neueren: ebenfalls abgelehnt
    expect(await totpService.verify(user.id, await generate({ secret }))).toMatchObject({
      ok: false,
    });
    expect(await totpService.verify(user.id, '123')).toMatchObject({ ok: false });
  });

  it('paralleler Replay: genau ein Erfolg', async () => {
    const { user, secret } = await enrolled();
    const code = await nextCode(secret);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => totpService.verify(user.id, code)),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it('Recovery-Codes: einmalig, Groß-/Kleinschreibung und Bindestrich egal, Audit', async () => {
    const { user, recoveryCodes } = await enrolled();
    const [first, second] = recoveryCodes;
    expect(await totpService.verify(user.id, first!.toUpperCase().replace('-', ' '))).toEqual({
      ok: true,
      usedRecoveryCode: true,
    });
    expect(await totpService.verify(user.id, first!)).toEqual({
      ok: false,
      usedRecoveryCode: false,
    });
    expect(await totpService.verify(user.id, 'aaaaa-aaaaa')).toMatchObject({ ok: false });
    expect((await totpService.status(user.id)).recoveryCodesLeft).toBe(9);
    const used = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'auth.2fa.recovery_used'));
    expect(used.at(-1)).toMatchObject({ entityId: user.id });
    expect(await totpService.verify(user.id, second!)).toMatchObject({ ok: true });
  });

  it('neue Recovery-Codes nur mit Re-Auth; alte werden ungültig', async () => {
    const { user, actor, recoveryCodes } = await enrolled();
    await expect(
      totpService.regenerateRecoveryCodes({ ...actor, reauthAt: null }),
    ).rejects.toMatchObject({ code: 'reauth_required' });
    const fresh = await totpService.regenerateRecoveryCodes(actor);
    expect(await totpService.verify(user.id, recoveryCodes[0]!)).toMatchObject({ ok: false });
    expect(await totpService.verify(user.id, fresh.recoveryCodes[0]!)).toMatchObject({ ok: true });
  });
});

describe('Richtlinie und Deaktivieren', () => {
  it('Deaktivieren mit Re-Auth, wenn nicht erzwungen', async () => {
    const { user, actor } = await enrolled();
    await expect(
      totpService.disable({ ...actor, reauthAt: new Date(Date.now() - 6 * 60_000) }),
    ).rejects.toMatchObject({ code: 'reauth_required' });
    await totpService.disable(actor);
    expect((await totpService.status(user.id)).enabled).toBe(false);
  });

  it('pro Kunde erzwungen: required, kein Deaktivieren', async () => {
    const customer = await createCustomer({ require2fa: true });
    const { user, actor } = await enrolled({ customerId: customer.id });
    expect(await totpService.isRequiredFor({ type: 'customer', customerId: customer.id })).toBe(
      true,
    );
    expect((await totpService.status(user.id)).required).toBe(true);
    await expect(totpService.disable(actor)).rejects.toMatchObject({ code: 'conflict' });
    const other = await createCustomer();
    expect(await totpService.isRequiredFor({ type: 'customer', customerId: other.id })).toBe(false);
  });

  it('für Betreiber über auth_policy erzwingbar (Standard: aus)', async () => {
    expect(await totpService.isRequiredFor({ type: 'staff', customerId: null })).toBe(false);
    await systemStateService.set('auth_policy', { requireStaff2fa: true }, null);
    expect(await totpService.isRequiredFor({ type: 'staff', customerId: null })).toBe(true);
    const { actor } = await enrolled();
    await expect(totpService.disable(actor)).rejects.toMatchObject({ code: 'conflict' });
    await systemStateService.set('auth_policy', { requireStaff2fa: false }, null);
  });

  it('Admin-Reset je Rolle: Superadmin, Kunde-Admin (eigener Kunde), sonst 403/404', async () => {
    const customerA = await createCustomer();
    const customerB = await createCustomer();
    const staff = await enrolled();
    const kundeA = await enrolled({ customerId: customerA.id });
    const kundeB = await enrolled({ customerId: customerB.id });

    await expect(
      totpService.adminReset(staffActor('operator'), staff.user.id),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      totpService.adminReset(customerActor('customer_admin', customerA.id), staff.user.id),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      totpService.adminReset(customerActor('customer_admin', customerA.id), kundeB.user.id),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      totpService.adminReset(customerActor('customer_user', customerA.id), kundeA.user.id),
    ).rejects.toMatchObject({ code: 'forbidden' });

    await totpService.adminReset(customerActor('customer_admin', customerA.id), kundeA.user.id);
    expect((await totpService.status(kundeA.user.id)).enabled).toBe(false);
    await totpService.adminReset(staffActor('superadmin'), staff.user.id);
    expect((await totpService.status(staff.user.id)).enabled).toBe(false);
    await expect(
      totpService.adminReset(staffActor('superadmin'), staff.user.id),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});
