/**
 * Systemeinstellungen (AP-B8): lesbar sind URL, Version, SMTP und Aufbewahrung (kommen aus der
 * Umgebung); änderbar ist die 2FA-Richtlinie für Betreiber (Standard: aus). Recht
 * `system.settings` (nur Superadmin, nie per API-Token).
 */
import 'server-only';
import { audit } from '../audit';
import { requirePermission } from '../authz/can';
import { getEnv } from '../config/env';
import type { SystemSettingsDto, SystemSettingsService } from '../contracts/system';
import { updateSystemSettingsInputSchema } from '../contracts/system';
import { withTx } from '../db/tx';
import { ValidationError } from '../errors';
import { mailer } from '../mail/mailer';
import { appVersion } from './update';
import { systemStateService } from './system-state';

const DEFAULT_POLICY = { requireStaff2fa: false };

async function read(): Promise<SystemSettingsDto> {
  const env = getEnv();
  const [policy, meta] = await Promise.all([
    systemStateService.get('auth_policy'),
    systemStateService.get('schema_meta'),
  ]);
  return {
    baseUrl: env.BASE_URL,
    version: appVersion(),
    schemaVersion: meta?.schemaVersion ?? null,
    smtp: {
      configured: Boolean(env.SMTP_HOST),
      host: env.SMTP_HOST ?? null,
      port: env.SMTP_HOST ? env.SMTP_PORT : null,
      security: env.SMTP_SECURITY,
      from: env.SMTP_FROM ?? null,
    },
    authPolicy: policy ?? DEFAULT_POLICY,
    auditRetentionDays: env.AUDIT_RETENTION_DAYS,
  };
}

export const systemSettingsService: SystemSettingsService = {
  async get(actor) {
    requirePermission(actor, 'system.settings', { siteId: null });
    return read();
  },

  async update(actor, rawInput) {
    requirePermission(actor, 'system.settings', { siteId: null });
    const input = updateSystemSettingsInputSchema.parse(rawInput);
    if (input.authPolicy) {
      const before = (await systemStateService.get('auth_policy')) ?? DEFAULT_POLICY;
      const after = input.authPolicy;
      await systemStateService.set('auth_policy', after, actor.userId);
      if (before.requireStaff2fa !== after.requireStaff2fa) {
        await withTx((tx) =>
          audit.record(tx, actor, {
            action: 'system.settings.changed',
            entityType: 'system',
            entityId: null,
            entityLabel: 'auth_policy',
            diff: { requireStaff2fa: [before.requireStaff2fa, after.requireStaff2fa] },
          }),
        );
      }
    }
    return read();
  },

  async sendTestMail(actor, to) {
    requirePermission(actor, 'system.settings', { siteId: null });
    if (!mailer.isConfigured()) return { ok: false, error: 'smtp_not_configured' };
    const connection = await mailer.verify();
    if (!connection.ok) return connection;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || to.length > 254) {
      throw new ValidationError([
        { path: 'to', code: 'invalid_email', message: 'E-Mail ungültig' },
      ]);
    }
    try {
      // Vorlage „password_changed“ ist harmlos und braucht keinen Link; Platzhalter nur zur Anzeige.
      await mailer.send({
        to,
        template: 'password_changed',
        locale: 'de',
        data: { name: actor.displayName, test: 'true' },
      });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message.slice(0, 200) : 'send_failed',
      };
    }
  },
};
