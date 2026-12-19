/**
 * App-seitiger Dienst des Web-Updaters (AP-B8, Plan B §3.7).
 *
 * Sicherheitsgrenzen: alle Methoden verlangen `system.update` (nur Superadmin, nie per
 * API-Token); jede schreibende Methode verlangt eine Authentifizierung ≤ 5 min. Die App hat
 * keinen Docker-Socket: Sie lädt Manifest und Signatur vom festen Host herunter und reicht sie
 * unverändert an den Updater durch, der Signatur, Versionspfad und Registry selbst prüft.
 */
import 'server-only';
import {
  type BackupMeta,
  type ChannelIndex,
  type JobDetail,
  type JobSummary,
  type JournalEvent,
  type RequestedBy,
  checkUpgrade,
  channelOf,
  compareVersions,
  planUpgradePath,
} from '@zorma-ipam/updater-contract';
import { audit } from '../audit';
import { requireRecentAuth } from '../auth/context';
import { requirePermission } from '../authz/can';
import type { Actor } from '../authz/types';
import { getEnv } from '../config/env';
import {
  type AvailableReleaseDto,
  type RollbackInput,
  type StartUpdateInput,
  UPDATE_REAUTH_MINUTES,
  type UpdateOverviewDto,
  type UpdateService,
} from '../contracts/system';
import { withTx } from '../db/tx';
import {
  ConflictError,
  RateLimitedError,
  UpstreamUnavailableError,
  ValidationError,
} from '../errors';
import { logger } from '../log';
import { UpdaterError, assertJobId, updaterClient } from '../updater-client';
import { fetchChannelIndex, fetchReleaseAssets } from '../updater-client/release-feed';
import { systemStateService } from './system-state';

/** Höchstens ein Abruf des Kanal-Index je Minute und Prozess (Plan B §4.1). */
export const UPDATE_CHECK_MIN_INTERVAL_MS = 60_000;
const CHANGELOG_RELEASES = 5;

interface FeedCache {
  index: ChannelIndex;
  fetchedAt: number;
  changelogs: Map<string, string | null>;
}
let feed: FeedCache | undefined;
let lastAttemptAt = 0;

/** Nur für Tests. */
export function resetUpdateServiceCache(): void {
  feed = undefined;
  lastAttemptAt = 0;
}

/** Laufende App-Version (Build-Argument bzw. `package.json`). */
export function appVersion(): string {
  return process.env.APP_VERSION ?? process.env.npm_package_version ?? '0.0.0';
}

const requestedBy = (actor: Actor): RequestedBy => ({
  via: 'web',
  userId: actor.userId,
  label: actor.displayName.slice(0, 255),
});

function authorize(actor: Actor, write: boolean): void {
  // Systemweite Aktion: nur mit globalem Scope (kein Standort, kein Kunde).
  requirePermission(actor, 'system.update', { siteId: null });
  if (write) requireRecentAuth(actor, UPDATE_REAUTH_MINUTES);
}

/** Fehlerantworten des Updaters in App-Fehler übersetzen (Details bleiben für die UI nutzbar). */
function translate(error: unknown): never {
  if (!(error instanceof UpdaterError)) throw error;
  const details = { updaterCode: error.code };
  switch (error.code) {
    case 'busy':
      throw new ConflictError('update_in_progress', {
        detail: error.message,
        details: { ...details, jobId: error.jobId },
      });
    case 'manifest_signature_invalid':
    case 'registry_not_allowed':
    case 'channel_mismatch':
    case 'version_not_newer':
    case 'upgrade_path_violation':
    case 'docker_version_too_old':
    case 'rollback_unavailable':
    case 'invalid_manifest':
      throw new ConflictError('conflict', { detail: error.message, details });
    case 'rate_limited':
      throw new RateLimitedError(60, { detail: error.message });
    case 'not_found':
    case 'invalid_request':
      throw new ValidationError([{ path: '', code: error.code, message: error.message }]);
    default:
      throw new UpstreamUnavailableError({ detail: error.message, details });
  }
}

/**
 * Kanal-Index laden und in `system_state.update_check` festhalten. Innerhalb von 60 s wird der
 * zwischengespeicherte Stand geliefert; `UPDATE_CHECK_ENABLED=false` schaltet den Abruf ab.
 */
async function loadFeed(updatedBy: number | null): Promise<FeedCache | null> {
  const env = getEnv();
  if (!env.UPDATE_CHECK_ENABLED) return null;
  const now = Date.now();
  if (feed && now - lastAttemptAt < UPDATE_CHECK_MIN_INTERVAL_MS) return feed;
  if (!feed && now - lastAttemptAt < UPDATE_CHECK_MIN_INTERVAL_MS) return null;
  lastAttemptAt = now;
  try {
    const index = await fetchChannelIndex();
    feed = { index, fetchedAt: now, changelogs: feed?.changelogs ?? new Map() };
    await systemStateService.set(
      'update_check',
      { checkedAt: new Date(now).toISOString(), latestVersion: index.latest, error: null },
      updatedBy,
    );
  } catch (error) {
    logger.warn({ err: error }, 'update check failed');
    await systemStateService.set(
      'update_check',
      {
        checkedAt: new Date(now).toISOString(),
        latestVersion: feed?.index.latest ?? null,
        error: error instanceof Error ? error.message.slice(0, 300) : 'Unbekannter Fehler',
      },
      updatedBy,
    );
  }
  return feed ?? null;
}

async function changelogFor(cache: FeedCache, version: string): Promise<string | null> {
  if (cache.changelogs.has(version)) return cache.changelogs.get(version) ?? null;
  const release = cache.index.releases.find((r) => r.version === version);
  let text: string | null = null;
  if (release) {
    try {
      text = (await fetchReleaseAssets(release)).manifest.changelog;
    } catch (error) {
      logger.warn({ err: error, version }, 'changelog unavailable');
    }
  }
  cache.changelogs.set(version, text);
  return text;
}

async function safeStatus() {
  try {
    return await updaterClient.status();
  } catch (error) {
    if (error instanceof UpdaterError || error instanceof UpstreamUnavailableError) return null;
    throw error;
  }
}

async function buildOverview(updatedBy: number | null): Promise<UpdateOverviewDto> {
  const env = getEnv();
  const [status, cache, check] = await Promise.all([
    safeStatus(),
    loadFeed(updatedBy),
    systemStateService.get('update_check'),
  ]);
  const installed = status?.version ?? null;
  const channel = status?.channel ?? env.UPDATE_CHANNEL;

  const available: AvailableReleaseDto[] = [];
  if (cache && installed) {
    const newer = cache.index.releases
      .filter((release) => compareVersions(release.version, installed) > 0)
      .filter((release) => channel === 'beta' || channelOf(release.version) === 'stable')
      .sort((a, b) => compareVersions(b.version, a.version));
    for (const [position, release] of newer.entries()) {
      const installable = checkUpgrade(
        { version: installed, channel },
        {
          version: release.version,
          channel: channelOf(release.version),
          minUpgradeFrom: release.minUpgradeFrom,
        },
      ).ok;
      available.push({
        version: release.version,
        publishedAt: release.publishedAt,
        securityFix: release.securityFix,
        contract: release.contract,
        installable,
        path: installable
          ? null
          : planUpgradePath(installed, release.version, cache.index.releases),
        changelog:
          position < CHANGELOG_RELEASES ? await changelogFor(cache, release.version) : null,
      });
    }
  }

  return {
    installedVersion: installed,
    channel,
    checkEnabled: env.UPDATE_CHECK_ENABLED,
    lastCheckAt: check?.checkedAt ?? null,
    lastCheckError: check?.error ?? null,
    available,
    updaterReachable: status !== null,
    busy: status?.state === 'busy',
    rollback: {
      available: status?.rollback.available ?? false,
      previousVersion: status?.previousVersion ?? null,
      method: status?.rollback.method ?? null,
    },
    lastBackupAt: status?.lastBackupAt ?? null,
  };
}

export const updateService: UpdateService = {
  async overview(actor) {
    authorize(actor, false);
    return buildOverview(actor.userId);
  },

  async checkNow(actor) {
    authorize(actor, false);
    if (Date.now() - lastAttemptAt < UPDATE_CHECK_MIN_INTERVAL_MS && lastAttemptAt !== 0) {
      throw new RateLimitedError(
        Math.ceil((UPDATE_CHECK_MIN_INTERVAL_MS - (Date.now() - lastAttemptAt)) / 1000),
      );
    }
    return buildOverview(actor.userId);
  },

  async pendingVersion() {
    const check = await systemStateService.get('update_check');
    const latest = check?.latestVersion;
    if (!latest || !getEnv().UPDATE_CHECK_ENABLED) return null;
    return compareVersions(latest, appVersion()) > 0 ? latest : null;
  },

  async start(actor, input: StartUpdateInput) {
    authorize(actor, true);
    if (input.confirmVersion.trim() !== input.version) {
      throw new ValidationError([
        {
          path: 'confirmVersion',
          code: 'confirm_mismatch',
          message: 'Die eingetippte Version stimmt nicht mit der Zielversion überein',
        },
      ]);
    }
    const cache = await loadFeed(actor.userId);
    const release = cache?.index.releases.find((r) => r.version === input.version);
    if (!cache || !release) {
      throw new ValidationError([
        { path: 'version', code: 'unknown_release', message: 'Version nicht im Kanal-Index' },
      ]);
    }
    const status = await updaterClient.status().catch(translate);
    const assets = await fetchReleaseAssets(release);
    if (assets.manifest.version !== input.version) {
      throw new UpstreamUnavailableError({ detail: 'Manifest passt nicht zur gewählten Version' });
    }
    let jobId: string;
    try {
      ({ jobId } = await updaterClient.startUpdate({
        manifest: assets.manifestRaw,
        signature: assets.signature,
        requestedBy: requestedBy(actor),
      }));
    } catch (error) {
      translate(error);
    }
    await withTx((tx) =>
      audit.record(tx, actor, {
        action: 'system.update.started',
        entityType: 'system',
        entityId: null,
        entityLabel: jobId,
        diff: { from: status.version, to: input.version, jobId, contract: release.contract },
      }),
    );
    return { jobId };
  },

  async rollback(actor, input: RollbackInput) {
    authorize(actor, true);
    const status = await updaterClient.status().catch(translate);
    const previous = status.previousVersion;
    if (!status.rollback.available || !previous) {
      throw new ConflictError('conflict', { detail: 'Kein Rollback möglich' });
    }
    if (input.confirmVersion.trim() !== previous) {
      throw new ValidationError([
        {
          path: 'confirmVersion',
          code: 'confirm_mismatch',
          message: 'Die eingetippte Version stimmt nicht mit der Vorversion überein',
        },
      ]);
    }
    let jobId: string;
    try {
      ({ jobId } = await updaterClient.rollback({
        requestedBy: requestedBy(actor),
        expectedPreviousVersion: previous,
      }));
    } catch (error) {
      translate(error);
    }
    await withTx((tx) =>
      audit.record(tx, actor, {
        action: 'system.update.started',
        entityType: 'system',
        entityId: null,
        entityLabel: jobId,
        diff: {
          rollback: true,
          from: status.version,
          to: previous,
          method: status.rollback.method,
          jobId,
        },
      }),
    );
    return { jobId };
  },

  async listJobs(actor): Promise<JobSummary[]> {
    authorize(actor, false);
    return (await updaterClient.listJobs().catch(translate)).jobs;
  },

  async getJob(actor, jobId): Promise<JobDetail> {
    authorize(actor, false);
    return updaterClient.getJob(assertJobId(jobId)).catch(translate);
  },

  async jobEvents(
    actor,
    jobId,
    since,
  ): Promise<{ events: JournalEvent[]; lastSeq: number; done: boolean }> {
    authorize(actor, false);
    return updaterClient.jobEvents(assertJobId(jobId), { since }).catch(translate);
  },

  async listBackups(actor): Promise<BackupMeta[]> {
    authorize(actor, false);
    return (await updaterClient.listBackups().catch(translate)).backups;
  },

  async startBackup(actor) {
    authorize(actor, true);
    let jobId: string;
    try {
      ({ jobId } = await updaterClient.startBackup({ requestedBy: requestedBy(actor) }));
    } catch (error) {
      translate(error);
    }
    await withTx((tx) =>
      audit.record(tx, actor, {
        action: 'system.backup.created',
        entityType: 'system',
        entityId: null,
        entityLabel: jobId,
        diff: { jobId, trigger: 'manual' },
      }),
    );
    return { jobId };
  },
};

/** Täglicher Check des Schedulers (kein Akteur, kein Recht nötig – schreibt nur `update_check`). */
export async function runScheduledUpdateCheck(): Promise<void> {
  await loadFeed(null);
}
