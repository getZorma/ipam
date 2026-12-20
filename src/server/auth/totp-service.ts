/**
 * TOTP-2FA (Plan B §1.3; Gesamtplan §5: für alle **optional**) – Besitzer AP-B3.
 *
 * - Erzwungen nur über `customers.require_2fa` bzw. `system_state.auth_policy.requireStaff2fa`
 *   (Standard: aus). Dann kein Deaktivieren; B1 verlangt die Einrichtung beim nächsten Login.
 * - Secret AES-256-GCM-verschlüsselt (`secretBox`, AAD = `user_totp:<id>`).
 * - Replay-Schutz über `last_used_step` (bedingtes UPDATE – auch bei parallelen Requests).
 * - 10 Recovery-Codes, nur SHA-256 gespeichert, jeweils einmal verwendbar.
 * - Deaktivieren und neue Recovery-Codes verlangen Re-Auth ≤ 5 min.
 */
import 'server-only';
import { createHash, randomInt } from 'node:crypto';
import { generateSecret, generateURI, verify as verifyOtp } from 'otplib';
import QRCode from 'qrcode';
import { audit } from '../audit';
import { can } from '../authz/can';
import type { Actor } from '../authz/types';
import { RECOVERY_CODE_COUNT, type TotpService, type TotpStatusDto } from '../contracts/auth';
import { withTx } from '../db/tx';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../errors';
import { findAuthUserById } from '../repo/auth/identity-repo';
import {
  advanceTotpStep,
  confirmTotp,
  countUnusedRecoveryCodes,
  customerRequires2fa,
  deleteTotp,
  findTotp,
  lockTotp,
  replaceRecoveryCodes,
  upsertPendingTotp,
  useRecoveryCode,
} from '../repo/auth/totp-repo';
import { readDb } from '../repo/base';
import { systemStateService } from '../services/system-state';
import { requireRecentAuth } from './recent-auth';
import { userAuditActor } from './entra/audit-actor';
import { secretBox } from './secret-box';

const ISSUER = 'Zorma IPAM';
const PERIOD_SECONDS = 30;
/** ±1 Zeitschritt Toleranz für Uhrabweichung. */
const EPOCH_TOLERANCE_SECONDS = 30;
const REAUTH_MINUTES = 5;
/** Recovery-Code: 10 Zeichen ohne verwechselbare Zeichen, angezeigt als `xxxxx-xxxxx`. */
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const RECOVERY_LENGTH = 10;

const totpAad = (userId: number) => `user_totp:${userId}`;

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** Recovery-Code normalisieren: Kleinbuchstaben, ohne Leerzeichen und Bindestriche. */
export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[\s-]/g, '');
}

function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    let raw = '';
    for (let i = 0; i < RECOVERY_LENGTH; i++)
      raw += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}

function assertInteractive(actor: Actor): void {
  if (actor.authMethod === 'api_token' || actor.authMethod === 'system') throw new ForbiddenError();
}

async function requiredFor(user: { type: 'staff' | 'customer'; customerId: number | null }) {
  if (user.type === 'customer') {
    return user.customerId !== null && (await customerRequires2fa(readDb(), user.customerId));
  }
  const policy = await systemStateService.get('auth_policy');
  return policy?.requireStaff2fa === true;
}

/** Prüft einen TOTP-Code; liefert den Zeitschritt oder `null`. */
async function checkCode(
  secret: string,
  code: string,
  afterTimeStep: number | null,
): Promise<number | null> {
  const result = await verifyOtp({
    secret,
    token: code,
    period: PERIOD_SECONDS,
    epochTolerance: EPOCH_TOLERANCE_SECONDS,
    ...(afterTimeStep !== null ? { afterTimeStep } : {}),
  });
  if (!result.valid) return null;
  return 'timeStep' in result && typeof result.timeStep === 'number' ? result.timeStep : null;
}

export const totpService: TotpService = {
  async status(userId) {
    const user = await findAuthUserById(readDb(), userId);
    if (!user) throw new NotFoundError('user');
    const row = await findTotp(readDb(), userId);
    const enabled = !!row?.confirmedAt;
    return {
      enabled,
      confirmedAt: row?.confirmedAt?.toISOString() ?? null,
      recoveryCodesLeft: enabled ? await countUnusedRecoveryCodes(readDb(), userId) : 0,
      required: await requiredFor(user),
    } satisfies TotpStatusDto;
  },

  async isRequiredFor(user) {
    return requiredFor(user);
  },

  async beginSetup(actor) {
    assertInteractive(actor);
    const user = await findAuthUserById(readDb(), actor.userId);
    if (!user || user.deleted) throw new NotFoundError('user');
    const existing = await findTotp(readDb(), actor.userId);
    if (existing?.confirmedAt)
      throw new ConflictError('conflict', { detail: 'totp_already_enabled' });

    const secret = generateSecret({ length: 20 });
    const { ciphertext, keyVersion } = secretBox.encrypt(secret, totpAad(actor.userId));
    await withTx((tx) => upsertPendingTotp(tx, actor.userId, ciphertext, keyVersion));
    const otpauthUri = generateURI({
      issuer: ISSUER,
      label: user.email,
      secret,
      period: PERIOD_SECONDS,
    });
    const qrDataUrl = await QRCode.toDataURL(otpauthUri, { errorCorrectionLevel: 'M', margin: 1 });
    return { otpauthUri, qrDataUrl, secret };
  },

  async confirmSetup(actor, code) {
    assertInteractive(actor);
    const codes = newRecoveryCodes();
    await withTx(async (tx) => {
      const row = await lockTotp(tx, actor.userId);
      if (!row) throw new NotFoundError('totp');
      if (row.confirmedAt) throw new ConflictError('conflict', { detail: 'totp_already_enabled' });
      const secret = secretBox.decrypt(row.secretEnc, totpAad(actor.userId), row.keyVersion);
      const step = await checkCode(secret, code.trim(), null);
      if (step === null) {
        throw new ValidationError([
          { path: 'code', code: 'invalid_totp_code', message: 'invalid_totp_code' },
        ]);
      }
      await confirmTotp(tx, actor.userId, step, new Date());
      await replaceRecoveryCodes(
        tx,
        actor.userId,
        codes.map((c) => sha256(normalizeRecoveryCode(c))),
      );
      await audit.record(tx, actor, {
        action: 'auth.2fa.enabled',
        entityType: 'user',
        entityId: actor.userId,
        entityLabel: actor.displayName,
        customerId: actor.customerId,
        diff: { method: 'totp' },
      });
    });
    return { recoveryCodes: codes };
  },

  async disable(actor) {
    assertInteractive(actor);
    requireRecentAuth(actor, REAUTH_MINUTES);
    const user = await findAuthUserById(readDb(), actor.userId);
    if (!user) throw new NotFoundError('user');
    if (await requiredFor(user)) throw new ConflictError('conflict', { detail: 'totp_required' });
    await withTx(async (tx) => {
      if (!(await deleteTotp(tx, actor.userId))) throw new NotFoundError('totp');
      await audit.record(tx, actor, {
        action: 'auth.2fa.disabled',
        entityType: 'user',
        entityId: actor.userId,
        entityLabel: actor.displayName,
        customerId: actor.customerId,
        diff: { by: 'self' },
      });
    });
  },

  async regenerateRecoveryCodes(actor) {
    assertInteractive(actor);
    requireRecentAuth(actor, REAUTH_MINUTES);
    const codes = newRecoveryCodes();
    await withTx(async (tx) => {
      const row = await lockTotp(tx, actor.userId);
      if (!row?.confirmedAt) throw new NotFoundError('totp');
      await replaceRecoveryCodes(
        tx,
        actor.userId,
        codes.map((c) => sha256(normalizeRecoveryCode(c))),
      );
      await audit.record(tx, actor, {
        action: 'auth.2fa.enabled',
        entityType: 'user',
        entityId: actor.userId,
        entityLabel: actor.displayName,
        customerId: actor.customerId,
        diff: { recoveryCodes: 'regenerated' },
      });
    });
    return { recoveryCodes: codes };
  },

  async verify(userId, code) {
    const input = code.trim();
    const failed = { ok: false, usedRecoveryCode: false };
    const row = await findTotp(readDb(), userId);
    if (!row?.confirmedAt) return failed;

    if (/^\d{6}$/.test(input)) {
      const secret = secretBox.decrypt(row.secretEnc, totpAad(userId), row.keyVersion);
      const step = await checkCode(secret, input, row.lastUsedStep ?? null);
      if (step === null) return failed;
      // Bedingtes UPDATE: ein paralleler Request mit demselben Code verliert hier.
      const fresh = await withTx((tx) => advanceTotpStep(tx, userId, step));
      return fresh ? { ok: true, usedRecoveryCode: false } : failed;
    }

    const normalized = normalizeRecoveryCode(input);
    if (normalized.length !== RECOVERY_LENGTH) return failed;
    const used = await withTx(async (tx) => {
      const ok = await useRecoveryCode(tx, userId, sha256(normalized), new Date());
      if (ok) {
        const user = await findAuthUserById(tx, userId);
        if (user) {
          await audit.record(tx, userAuditActor(user, { ip: null, requestId: 'totp-verify' }), {
            action: 'auth.2fa.recovery_used',
            entityType: 'user',
            entityId: userId,
            entityLabel: user.email,
            customerId: user.customerId,
            diff: { remaining: await countUnusedRecoveryCodes(tx, userId) },
          });
        }
      }
      return ok;
    });
    return used ? { ok: true, usedRecoveryCode: true } : failed;
  },

  async adminReset(actor, userId) {
    assertInteractive(actor);
    const target = await findAuthUserById(readDb(), userId);
    if (!target || target.deleted) throw new NotFoundError('user');
    // Sichtbarkeit: Kundenakteure sehen nur Benutzer ihrer Mandanten.
    if (target.type === 'customer') {
      const visible =
        actor.type === 'staff' ||
        actor.grants.some(
          (g) => g.scope.type === 'customer' && g.scope.customerId === target.customerId,
        );
      if (!visible) throw new NotFoundError('user');
      if (!can(actor, 'customer_user.manage', { customerId: target.customerId })) {
        throw new ForbiddenError({ details: { permission: 'customer_user.manage' } });
      }
    } else {
      if (actor.type !== 'staff') throw new NotFoundError('user');
      if (!can(actor, 'user.manage')) {
        throw new ForbiddenError({ details: { permission: 'user.manage' } });
      }
    }
    requireRecentAuth(actor, REAUTH_MINUTES);
    await withTx(async (tx) => {
      if (!(await deleteTotp(tx, userId))) throw new NotFoundError('totp');
      await audit.record(tx, actor, {
        action: 'auth.2fa.disabled',
        entityType: 'user',
        entityId: userId,
        entityLabel: target.email,
        customerId: target.customerId,
        diff: { by: 'admin' },
      });
    });
  },
};
