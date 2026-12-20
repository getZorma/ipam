import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetEnvCache } from '@/server/config/env';
import { getDb } from '@/server/db/client';
import { auditLog } from '@/server/db/schema';
import {
  ConflictError,
  ForbiddenError,
  RateLimitedError,
  ReauthRequiredError,
  UpstreamUnavailableError,
  ValidationError,
} from '@/server/errors';
import { updateService, resetUpdateServiceCache } from '@/server/services/update';
import { resetSystemStateCache, systemStateService } from '@/server/services/system-state';
import { systemSettingsService } from '@/server/services/system-settings';
import { runScheduledUpdateCheck } from '@/server/services/update';
import { assertAllowedAssetUrl } from '@/server/updater-client/release-feed';
import { actorsForMatrix, asApiToken, customerActor, staffActor } from '@tests/factories';
import {
  type MockFeed,
  type MockUpdater,
  baseStatus,
  startMockFeed,
  startMockUpdater,
  TOKEN,
  JOB_ID,
} from './mock-updater';

let updater: MockUpdater;
let feed: MockFeed;

const RELEASES = [
  { version: '1.3.0', securityFix: true, changelog: '## 1.3.0\n\n- Sicherheitsfix' },
  { version: '1.4.0', contract: true, minUpgradeFrom: '1.3.0', changelog: '- Contract' },
  { version: '1.1.0' },
];

const admin = () => staffActor('superadmin');

beforeAll(async () => {
  updater = await startMockUpdater();
  feed = await startMockFeed(RELEASES);
  process.env.UPDATER_URL = updater.url;
  process.env.UPDATER_TOKEN = TOKEN;
  process.env.UPDATE_MANIFEST_BASE_URL = feed.url;
  process.env.UPDATE_CHECK_ENABLED = 'true';
  resetEnvCache();
});

afterAll(async () => {
  await Promise.all([updater.close(), feed.close()]);
  for (const key of [
    'UPDATER_URL',
    'UPDATER_TOKEN',
    'UPDATE_MANIFEST_BASE_URL',
    'UPDATE_CHECK_ENABLED',
  ]) {
    delete process.env[key];
  }
  resetEnvCache();
});

beforeEach(() => {
  resetUpdateServiceCache();
  resetSystemStateCache();
  updater.requests.length = 0;
  updater.status = baseStatus();
  updater.failUpdate = null;
  feed.hits.length = 0;
});

describe('Recht system.update: nur Superadmin, nie per API-Token', () => {
  it('alle Methoden verlangen das Recht – Matrix je Rolle', async () => {
    const actors = actorsForMatrix({ customerId: 1 });
    for (const [role, actor] of Object.entries(actors)) {
      const calls = [
        () => updateService.overview(actor),
        () => updateService.listJobs(actor),
        () => updateService.listBackups(actor),
        () => updateService.getJob(actor, JOB_ID),
        () => updateService.jobEvents(actor, JOB_ID, 0),
        () => updateService.start(actor, { version: '1.3.0', confirmVersion: '1.3.0' }),
        () => updateService.startBackup(actor),
        () => updateService.rollback(actor, { confirmVersion: '1.1.0' }),
        () => updateService.checkNow(actor),
      ];
      for (const call of calls) {
        if (role === 'superadmin') continue;
        await expect(call(), role).rejects.toBeInstanceOf(ForbiddenError);
      }
    }
    // Nicht-Superadmins haben den Updater nie angesprochen.
    expect(updater.requests).toHaveLength(0);
  });

  it('Superadmin mit API-Token wird abgelehnt', async () => {
    const token = asApiToken(admin());
    await expect(updateService.overview(token)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateService.startBackup(token)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('Kundenakteure und Standort-Admins haben es nicht', async () => {
    await expect(updateService.overview(customerActor('customer_admin', 1))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(
      updateService.overview(staffActor('superadmin', { siteId: 1 })),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('Re-Auth ≤ 5 min und Bestätigung durch Eintippen', () => {
  const stale = () => staffActor('superadmin', { reauthAt: new Date(Date.now() - 6 * 60_000) });
  const never = () => staffActor('superadmin', { reauthAt: null });

  it('Start, Backup und Rollback scheitern ohne frische Anmeldung – ohne Updater-Aufruf', async () => {
    updater.status = baseStatus({
      previousVersion: '1.1.0',
      rollback: { available: true, method: 'images' },
    });
    for (const actor of [stale(), never()]) {
      await expect(
        updateService.start(actor, { version: '1.3.0', confirmVersion: '1.3.0' }),
      ).rejects.toBeInstanceOf(ReauthRequiredError);
      await expect(updateService.startBackup(actor)).rejects.toBeInstanceOf(ReauthRequiredError);
      await expect(
        updateService.rollback(actor, { confirmVersion: '1.1.0' }),
      ).rejects.toMatchObject({ code: 'reauth_required', details: { maxAgeMinutes: 5 } });
    }
    expect(updater.requests).toHaveLength(0);
    expect(feed.hits).toHaveLength(0);
  });

  it('Lesen braucht keine frische Anmeldung', async () => {
    await expect(updateService.overview(stale())).resolves.toBeTruthy();
  });

  it('falsch eingetippte Zielversion wird abgelehnt', async () => {
    await expect(
      updateService.start(admin(), { version: '1.3.0', confirmVersion: '1.3.1' }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(updater.requests.some((r) => r.path === '/v1/updates')).toBe(false);
  });

  it('Rollback verlangt die eingetippte Vorversion', async () => {
    updater.status = baseStatus({
      previousVersion: '1.1.0',
      rollback: { available: true, method: 'restore' },
    });
    await expect(
      updateService.rollback(admin(), { confirmVersion: '1.2.0' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(updateService.rollback(admin(), { confirmVersion: '1.1.0' })).resolves.toEqual({
      jobId: JOB_ID,
    });
    const call = updater.requests.find((r) => r.path === '/v1/rollback')!;
    expect(JSON.parse(call.body)).toMatchObject({
      expectedPreviousVersion: '1.1.0',
      requestedBy: { via: 'web' },
    });
  });
});

describe('Update starten', () => {
  it('lädt Manifest + Signatur vom festen Host, reicht sie unverändert durch und schreibt Audit', async () => {
    const actor = admin();
    await expect(
      updateService.start(actor, { version: '1.3.0', confirmVersion: '1.3.0' }),
    ).resolves.toEqual({ jobId: JOB_ID });
    const call = updater.requests.find((r) => r.path === '/v1/updates')!;
    expect(call.hmacOk).toBe(true);
    const body = JSON.parse(call.body) as {
      manifest: string;
      signature: string;
      requestedBy: unknown;
    };
    expect(JSON.parse(body.manifest)).toMatchObject({ version: '1.3.0', securityFix: true });
    expect(body.signature).toMatch(/^[A-Za-z0-9+/]{86}==$/);
    expect(body.requestedBy).toMatchObject({ via: 'web', userId: actor.userId });
    const entries = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'system.update.started'));
    expect(entries.at(-1)).toMatchObject({ entityType: 'system', actorUserId: actor.userId });
    expect(entries.at(-1)?.diff).toMatchObject({ from: '1.2.0', to: '1.3.0', jobId: JOB_ID });
  });

  it('unbekannte Version ⇒ 400, keine Manifest-URL wird aus Eingaben abgeleitet', async () => {
    await expect(
      updateService.start(admin(), { version: '9.9.9', confirmVersion: '9.9.9' }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(feed.hits.every((p) => p === '/download/channels/stable.json')).toBe(true);
  });

  it('Updater-Ablehnungen werden übersetzt (busy ⇒ update_in_progress, Signatur ⇒ conflict)', async () => {
    updater.failUpdate = { status: 409, code: 'busy' };
    await expect(
      updateService.start(admin(), { version: '1.3.0', confirmVersion: '1.3.0' }),
    ).rejects.toMatchObject({ code: 'update_in_progress' });
    updater.failUpdate = { status: 403, code: 'manifest_signature_invalid' };
    const error = await updateService
      .start(admin(), { version: '1.3.0', confirmVersion: '1.3.0' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect(error).toMatchObject({ details: { updaterCode: 'manifest_signature_invalid' } });
  });

  it('Updater nicht erreichbar ⇒ upstream_unavailable', async () => {
    const original = process.env.UPDATER_URL;
    process.env.UPDATER_URL = 'http://127.0.0.1:1';
    resetEnvCache();
    try {
      await expect(
        updateService.start(admin(), { version: '1.3.0', confirmVersion: '1.3.0' }),
      ).rejects.toBeInstanceOf(UpstreamUnavailableError);
    } finally {
      process.env.UPDATER_URL = original;
      resetEnvCache();
    }
  });
});

describe('Übersicht', () => {
  it('zeigt verfügbare Releases mit Kennzeichen, Zwischenversion und Changelog', async () => {
    const overview = await updateService.overview(admin());
    expect(overview).toMatchObject({
      installedVersion: '1.2.0',
      channel: 'stable',
      updaterReachable: true,
      busy: false,
    });
    // 1.1.0 ist älter und fehlt; neueste zuerst
    expect(overview.available.map((r) => r.version)).toEqual(['1.4.0', '1.3.0']);
    const [contract, security] = overview.available;
    expect(security).toMatchObject({ securityFix: true, contract: false, installable: true });
    expect(security?.changelog).toContain('Sicherheitsfix');
    expect(contract).toMatchObject({
      contract: true,
      installable: false,
      path: ['1.3.0', '1.4.0'],
    });
  });

  it('Updater offline ⇒ Übersicht lädt trotzdem, updaterReachable=false', async () => {
    const original = process.env.UPDATER_URL;
    process.env.UPDATER_URL = 'http://127.0.0.1:1';
    resetEnvCache();
    try {
      const overview = await updateService.overview(admin());
      expect(overview.updaterReachable).toBe(false);
      expect(overview.available).toEqual([]);
    } finally {
      process.env.UPDATER_URL = original;
      resetEnvCache();
    }
  });

  it('Backups: nur Metadaten, durchgereicht', async () => {
    updater.backups = [
      {
        file: 'manual-1.2.0-20261219T101500Z.sql.zst',
        kind: 'manual',
        createdAt: '2026-12-19T10:15:00.000Z',
        appVersion: '1.2.0',
        schemaVersion: 5,
        sizeBytes: 1234,
        sha256: 'b'.repeat(64),
        encrypted: false,
        fromVersion: null,
        toVersion: null,
        jobId: null,
      },
    ];
    expect(await updateService.listBackups(admin())).toHaveLength(1);
    await expect(updateService.startBackup(admin())).resolves.toEqual({ jobId: JOB_ID });
    const entries = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'system.backup.created'));
    expect(entries.length).toBeGreaterThan(0);
  });
});

describe('Update-Check', () => {
  it('höchstens 1×/min: zweiter Abruf kommt aus dem Cache, checkNow wird gedrosselt', async () => {
    await updateService.overview(admin());
    await updateService.overview(admin());
    expect(feed.hits.filter((p) => p.endsWith('stable.json'))).toHaveLength(1);
    await expect(updateService.checkNow(admin())).rejects.toBeInstanceOf(RateLimitedError);
  });

  it('merkt das Ergebnis für den Banner in system_state.update_check', async () => {
    await runScheduledUpdateCheck();
    expect(await systemStateService.get('update_check')).toMatchObject({
      latestVersion: '1.4.0',
      error: null,
    });
    expect(await updateService.pendingVersion()).toBe('1.4.0');
  });

  it('abschaltbar: kein Abruf, kein Banner', async () => {
    process.env.UPDATE_CHECK_ENABLED = 'false';
    resetEnvCache();
    try {
      await runScheduledUpdateCheck();
      expect(feed.hits).toHaveLength(0);
      expect(await updateService.pendingVersion()).toBeNull();
      expect((await updateService.overview(admin())).checkEnabled).toBe(false);
    } finally {
      process.env.UPDATE_CHECK_ENABLED = 'true';
      resetEnvCache();
    }
  });

  it('Fehler des Feeds landen im Zustand statt zu werfen', async () => {
    const original = process.env.UPDATE_MANIFEST_BASE_URL;
    process.env.UPDATE_MANIFEST_BASE_URL = 'http://127.0.0.1:1';
    resetEnvCache();
    try {
      await runScheduledUpdateCheck();
      expect((await systemStateService.get('update_check'))?.error).toBeTruthy();
    } finally {
      process.env.UPDATE_MANIFEST_BASE_URL = original;
      resetEnvCache();
    }
  });

  it('Manifest-URLs nur vom festen Host (https bzw. Loopback außerhalb der Produktion)', () => {
    const base = 'https://github.com/getZorma/ipam/releases';
    expect(() => assertAllowedAssetUrl(`${base}/download/v1/release.json`, base)).not.toThrow();
    for (const bad of [
      'https://evil.example/release.json',
      'http://github.com/release.json',
      'https://github.com.evil.example/release.json',
      'file:///etc/passwd',
      'ftp://github.com/x',
    ]) {
      expect(() => assertAllowedAssetUrl(bad, base), bad).toThrow(UpstreamUnavailableError);
    }
  });
});

describe('Systemeinstellungen', () => {
  it('nur Superadmin; 2FA-Richtlinie standardmäßig aus, Änderung wird auditiert', async () => {
    const actors = actorsForMatrix({ customerId: 1 });
    for (const [role, actor] of Object.entries(actors)) {
      if (role === 'superadmin') continue;
      await expect(systemSettingsService.get(actor), role).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        systemSettingsService.update(actor, { authPolicy: { requireStaff2fa: true } }),
        role,
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        systemSettingsService.sendTestMail(actor, 'a@b.test'),
        role,
      ).rejects.toBeInstanceOf(ForbiddenError);
    }
    const actor = admin();
    expect((await systemSettingsService.get(actor)).authPolicy).toEqual({ requireStaff2fa: false });
    const updated = await systemSettingsService.update(actor, {
      authPolicy: { requireStaff2fa: true },
    });
    expect(updated.authPolicy.requireStaff2fa).toBe(true);
    expect(await systemStateService.get('auth_policy')).toEqual({ requireStaff2fa: true });
    const entries = await getDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'system.settings.changed'));
    expect(entries.at(-1)?.diff).toEqual({ requireStaff2fa: [false, true] });
    await expect(systemSettingsService.get(asApiToken(actor))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});
