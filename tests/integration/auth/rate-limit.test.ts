/**
 * Rate-Limit in `rate_limit_buckets` (AP-B1): atomar, mit Fenster und Sperre, nie dauerhaft;
 * dazu die Wrapper-Vorprüfungen `enforceRateLimit()` und `assertWritable()` gegen die echte
 * Datenbank.
 */
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { bucketKeyHash, rateLimiter } from '@/server/auth/rate-limiter';
import { RATE_LIMITS, type RateLimitRule } from '@/server/contracts/auth';
import { getDb } from '@/server/db/client';
import { rateLimitBuckets } from '@/server/db/schema';
import { MaintenanceError, RateLimitedError } from '@/server/errors';
import { assertWritable, enforceRateLimit } from '@/server/http/guards';
import { readBucket } from '@/server/repo/auth/rate-limit-repo';
import { resetSystemStateCache, systemStateService } from '@/server/services/system-state';
import { ageRateLimits, clearRateLimits } from './support';

const rule = (overrides: Partial<RateLimitRule> = {}): RateLimitRule => ({
  name: `test:${Math.random().toString(36).slice(2)}`,
  limit: 5,
  windowSeconds: 60,
  ...overrides,
});

beforeEach(async () => {
  await clearRateLimits();
});

describe('hit – Anfragen zählen', () => {
  it('`limit` Treffer je Fenster sind erlaubt, der nächste nicht', async () => {
    const r = rule({ limit: 3 });
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await rateLimiter.hit(r, 'k'));
    expect(results.map((x) => x.allowed)).toEqual([true, true, true, false, false]);
    expect(results.map((x) => x.remaining)).toEqual([2, 1, 0, 0, 0]);
    expect(results[3]!.retryAfterSeconds).toBeGreaterThan(0);
    expect(results[3]!.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it('Schlüssel und Regeln sind unabhängig', async () => {
    const a = rule({ limit: 1 });
    const b = rule({ limit: 1 });
    expect((await rateLimiter.hit(a, 'x')).allowed).toBe(true);
    expect((await rateLimiter.hit(a, 'x')).allowed).toBe(false);
    expect((await rateLimiter.hit(a, 'y')).allowed).toBe(true);
    expect((await rateLimiter.hit(b, 'x')).allowed).toBe(true);
  });

  it('atomar: 60 parallele Treffer – genau `limit` werden zugelassen', async () => {
    const r = rule({ limit: 10 });
    const results = await Promise.all(
      Array.from({ length: 60 }, () => rateLimiter.hit(r, 'parallel')),
    );
    const state = await readBucket(bucketKeyHash(r, 'parallel'));
    // Kein Treffer geht verloren, und das Limit wird weder unter- noch überschritten.
    expect(state!.count).toBe(60);
    expect(results.filter((x) => x.allowed)).toHaveLength(10);
    expect(state!.blockedUntil).not.toBeNull();
  });

  it('attempt: exakter Zählerstand je Versuch – auch parallel; genau einer löst die Sperre aus', async () => {
    const r = rule({ limit: 5 });
    const results = await Promise.all(
      Array.from({ length: 30 }, () => rateLimiter.attempt(r, 'parallel')),
    );
    expect(results.map((x) => x.count).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 30 }, (_, i) => i + 1),
    );
    expect(
      results
        .filter((x) => x.allowed)
        .map((x) => x.count)
        .sort(),
    ).toEqual([1, 2, 3, 4, 5]);
    expect(results.filter((x) => x.justBlocked)).toHaveLength(1);
    expect(results.find((x) => x.justBlocked)!.count).toBe(6);
  });

  it('forgive nimmt einen Versuch zurück (nie unter null)', async () => {
    const r = rule({ limit: 2 });
    expect((await rateLimiter.attempt(r, 'k')).count).toBe(1);
    await rateLimiter.forgive(r, 'k');
    expect((await rateLimiter.attempt(r, 'k')).count).toBe(1);
    expect((await rateLimiter.attempt(r, 'k')).count).toBe(2);
    await rateLimiter.forgive(r, 'k');
    await rateLimiter.forgive(r, 'k');
    await rateLimiter.forgive(r, 'k');
    expect((await rateLimiter.attempt(r, 'k')).count).toBe(1);
    await rateLimiter.forgive(r, 'unbekannt');
  });

  it('nacheinander: genau `limit` Zusagen', async () => {
    const r = rule({ limit: 10 });
    let allowed = 0;
    for (let i = 0; i < 25; i++) if ((await rateLimiter.hit(r, 'seq')).allowed) allowed++;
    expect(allowed).toBe(10);
  });

  it('nach Ablauf des Fensters beginnt der Zähler neu (keine Dauersperre)', async () => {
    const r = rule({ limit: 2 });
    for (let i = 0; i < 4; i++) await rateLimiter.hit(r, 'k');
    expect((await rateLimiter.peek(r, 'k')).allowed).toBe(false);

    await ageRateLimits(61);
    expect(await rateLimiter.peek(r, 'k')).toEqual({
      allowed: true,
      remaining: 2,
      retryAfterSeconds: 0,
    });
    expect(await rateLimiter.hit(r, 'k')).toMatchObject({ allowed: true, remaining: 1 });
    const state = await readBucket(bucketKeyHash(r, 'k'));
    expect(state).toMatchObject({ count: 1, blockedUntil: null });
    expect(Date.now() - state!.windowStart.getTime()).toBeLessThan(5_000);
  });

  it('`blockSeconds`: Sperre ab der Überschreitung, unabhängig vom Fensterende', async () => {
    const r = rule({ limit: 2, windowSeconds: 60, blockSeconds: 600 });
    await rateLimiter.hit(r, 'k');
    await rateLimiter.hit(r, 'k');
    const exceeded = await rateLimiter.hit(r, 'k');
    expect(exceeded.allowed).toBe(false);
    expect(exceeded.retryAfterSeconds).toBeGreaterThan(590);
    expect(exceeded.retryAfterSeconds).toBeLessThanOrEqual(600);

    // Das Fenster ist abgelaufen, die Sperre läuft noch.
    await ageRateLimits(120);
    const still = await rateLimiter.hit(r, 'k');
    expect(still.allowed).toBe(false);
    expect(still.retryAfterSeconds).toBeLessThanOrEqual(480);
    // Weitere Treffer verlängern die Sperre nicht.
    const before = (await readBucket(bucketKeyHash(r, 'k')))!.blockedUntil!.getTime();
    for (let i = 0; i < 5; i++) await rateLimiter.hit(r, 'k');
    expect((await readBucket(bucketKeyHash(r, 'k')))!.blockedUntil!.getTime()).toBe(before);

    await ageRateLimits(600);
    expect((await rateLimiter.hit(r, 'k')).allowed).toBe(true);
  });

  it('unzulässige Regeln werden abgelehnt', async () => {
    await expect(rateLimiter.hit(rule({ limit: 0 }), 'k')).rejects.toThrow();
    await expect(rateLimiter.hit(rule({ windowSeconds: 0 }), 'k')).rejects.toThrow();
  });
});

describe('fail – Fehlversuche zählen', () => {
  it('mit dem `limit`-ten Fehlversuch beginnt die Sperre bis zum Fensterende', async () => {
    const r = rule({ limit: 3, windowSeconds: 900 });
    expect(await rateLimiter.fail(r, 'k')).toMatchObject({ allowed: true, remaining: 2 });
    expect(await rateLimiter.fail(r, 'k')).toMatchObject({ allowed: true, remaining: 1 });
    const third = await rateLimiter.fail(r, 'k');
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSeconds).toBeGreaterThan(890);
    expect(third.retryAfterSeconds).toBeLessThanOrEqual(900);
    expect((await rateLimiter.peek(r, 'k')).allowed).toBe(false);
  });

  it('RATE_LIMITS.loginAccount: 10 Fehlversuche ⇒ 15 Minuten Sperre ab dem zehnten', async () => {
    const r = RATE_LIMITS.loginAccount;
    for (let i = 1; i <= 9; i++)
      expect((await rateLimiter.fail(r, 'konto')).allowed, `#${i}`).toBe(true);
    // Der zehnte Fehlversuch fällt spät ins Fenster: die Sperre zählt ab jetzt, nicht ab Fensterbeginn.
    await ageRateLimits(800);
    const tenth = await rateLimiter.fail(r, 'konto');
    expect(tenth.allowed).toBe(false);
    expect(tenth.retryAfterSeconds).toBeGreaterThan(890);
    await ageRateLimits(899);
    expect((await rateLimiter.peek(r, 'konto')).allowed).toBe(false);
    await ageRateLimits(2);
    expect((await rateLimiter.peek(r, 'konto')).allowed).toBe(true);
  });

  it('reset löscht Zähler und Sperre', async () => {
    const r = rule({ limit: 1 });
    await rateLimiter.fail(r, 'k');
    expect((await rateLimiter.peek(r, 'k')).allowed).toBe(false);
    await rateLimiter.reset(r, 'k');
    expect(await rateLimiter.peek(r, 'k')).toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 0,
    });
    await rateLimiter.reset(r, 'gibt-es-nicht');
  });
});

describe('Speicherung und Aufräumen', () => {
  it('in der Tabelle steht nur der Hash, kein Klartext', async () => {
    await rateLimiter.fail(RATE_LIMITS.loginAccount, 'erika@example.test');
    const [rows] = await getDb().execute(sql`SELECT HEX(key_hash) AS k FROM rate_limit_buckets`);
    const hex = (rows as unknown as { k: string }[]).map((row) => row.k);
    expect(hex).toEqual([
      bucketKeyHash(RATE_LIMITS.loginAccount, 'erika@example.test').toString('hex').toUpperCase(),
    ]);
    expect(Buffer.from(hex[0]!, 'hex').toString('latin1')).not.toContain('erika');
  });

  it('purgeExpired löscht alte Buckets ohne laufende Sperre', async () => {
    const short = rule({ limit: 1 });
    const blocked = rule({ limit: 1, blockSeconds: 3 * 24 * 3600 });
    await rateLimiter.hit(short, 'alt');
    await rateLimiter.fail(blocked, 'gesperrt');
    await ageRateLimits(25 * 3600);
    await rateLimiter.hit(short, 'neu');

    expect(await rateLimiter.purgeExpired()).toBe(1);
    const remaining = await getDb().select().from(rateLimitBuckets);
    expect(remaining).toHaveLength(2);
    expect((await rateLimiter.peek(blocked, 'gesperrt')).allowed).toBe(false);
    expect(await rateLimiter.purgeExpired()).toBe(0);
  });
});

describe('Vorprüfungen der Wrapper', () => {
  it('enforceRateLimit wirft 429 mit Wartezeit', async () => {
    const r = rule({ limit: 2 });
    await enforceRateLimit(r, 'u1');
    await enforceRateLimit(r, 'u1');
    const error = await enforceRateLimit(r, 'u1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).status).toBe(429);
    expect((error as RateLimitedError).retryAfterSeconds).toBeGreaterThan(0);
    await expect(enforceRateLimit(r, 'u2')).resolves.toBeUndefined();
  });

  it('assertWritable: im Wartungsmodus 503, sonst frei; Ausnahmen ausdrücklich', async () => {
    const setMaintenance = async (enabled: boolean) => {
      // So schreibt `ipamctl` die Zeile – direkt per SQL (B §3.4).
      await getDb().execute(
        sql`INSERT INTO system_state (state_key, value) VALUES ('maintenance', ${JSON.stringify({ enabled, reason: enabled ? 'update 0.1.0 → 0.2.0' : null, since: enabled ? new Date().toISOString() : null, jobId: null })})
            ON DUPLICATE KEY UPDATE value = VALUES(value)`,
      );
      resetSystemStateCache();
    };

    await expect(assertWritable()).resolves.toBeUndefined();
    await setMaintenance(true);
    const error = await assertWritable().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MaintenanceError);
    expect((error as MaintenanceError).status).toBe(503);
    expect((error as MaintenanceError).code).toBe('maintenance');
    await expect(assertWritable({ exempt: true })).resolves.toBeUndefined();
    expect(await systemStateService.isMaintenance()).toBe(true);

    await setMaintenance(false);
    await expect(assertWritable()).resolves.toBeUndefined();
  });

  it('assertWritable: unlesbarer Zustand sperrt (fail-closed)', async () => {
    await getDb().execute(
      sql`INSERT INTO system_state (state_key, value) VALUES ('maintenance', '{"enabled":"vielleicht"}')
          ON DUPLICATE KEY UPDATE value = VALUES(value)`,
    );
    resetSystemStateCache();
    await expect(assertWritable()).rejects.toBeInstanceOf(MaintenanceError);
    await systemStateService.set(
      'maintenance',
      { enabled: false, reason: null, since: null, jobId: null },
      null,
    );
    await expect(assertWritable()).resolves.toBeUndefined();
  });
});
