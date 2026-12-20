/** Auswertung der Rate-Limit-Buckets (AP-B1) – ohne Datenbank; atomar gegen MariaDB in tests/integration/auth. */
import { describe, expect, it } from 'vitest';
import { RATE_LIMITS, type RateLimitRule } from '../contracts/auth';
import { failureDelayMs } from './login-service';
import { bucketKeyHash, evaluateBucket } from './rate-limiter';

const now = new Date('2026-12-19T12:00:00Z');
const secondsAgo = (s: number) => new Date(now.getTime() - s * 1000);
const inSeconds = (s: number) => new Date(now.getTime() + s * 1000);
const rule: RateLimitRule = { name: 'test', limit: 5, windowSeconds: 900 };

describe('evaluateBucket', () => {
  it('ohne Bucket: alles frei', () => {
    for (const mode of ['hit', 'fail', 'peek'] as const) {
      expect(evaluateBucket(rule, null, now, mode)).toEqual({
        allowed: true,
        remaining: 5,
        retryAfterSeconds: 0,
      });
    }
  });

  it('hit: `limit` Treffer sind erlaubt, der nächste nicht', () => {
    const at = (count: number) =>
      evaluateBucket(rule, { windowStart: secondsAgo(60), count, blockedUntil: null }, now, 'hit');
    expect(at(1)).toMatchObject({ allowed: true, remaining: 4 });
    expect(at(5)).toMatchObject({ allowed: true, remaining: 0 });
    expect(at(6)).toMatchObject({ allowed: false, remaining: 0, retryAfterSeconds: 840 });
  });

  it('fail/peek: mit dem `limit`-ten Fehlversuch ist Schluss', () => {
    const at = (count: number, mode: 'fail' | 'peek') =>
      evaluateBucket(rule, { windowStart: secondsAgo(60), count, blockedUntil: null }, now, mode);
    expect(at(4, 'fail')).toMatchObject({ allowed: true, remaining: 1 });
    expect(at(5, 'fail')).toMatchObject({ allowed: false, remaining: 0, retryAfterSeconds: 840 });
    expect(at(4, 'peek')).toMatchObject({ allowed: true, remaining: 1 });
    expect(at(5, 'peek')).toMatchObject({ allowed: false, retryAfterSeconds: 840 });
  });

  it('laufende Sperre: abgelehnt mit Restzeit – auch wenn das Fenster abgelaufen ist', () => {
    const state = { windowStart: secondsAgo(2000), count: 11, blockedUntil: inSeconds(300) };
    for (const mode of ['hit', 'fail', 'peek'] as const) {
      expect(evaluateBucket(rule, state, now, mode)).toEqual({
        allowed: false,
        remaining: 0,
        retryAfterSeconds: 300,
      });
    }
  });

  it('hit: eine im selben Fenster von einem parallelen Treffer ausgelöste Sperre gilt nicht für Treffer innerhalb des Limits', () => {
    // Zählerstand 3 stammt exakt aus diesem Treffer; beim Rücklesen steht bereits die Sperre,
    // die ein paralleler sechster Treffer ausgelöst hat.
    const windowStart = secondsAgo(10);
    const untilWindowEnd = { windowStart, count: 3, blockedUntil: inSeconds(890) };
    expect(evaluateBucket(rule, untilWindowEnd, now, 'hit')).toMatchObject({
      allowed: true,
      remaining: 2,
    });

    const withBlock: RateLimitRule = { ...rule, blockSeconds: 900 };
    const sameWindow = { windowStart, count: 3, blockedUntil: inSeconds(895) };
    expect(evaluateBucket(withBlock, sameWindow, now, 'hit')).toMatchObject({ allowed: true });
    // Eine Sperre aus einem früheren Fenster gilt dagegen weiter.
    const earlier = { windowStart, count: 1, blockedUntil: inSeconds(300) };
    expect(evaluateBucket(withBlock, earlier, now, 'hit')).toMatchObject({
      allowed: false,
      retryAfterSeconds: 300,
    });
    // fail/peek bleiben streng.
    expect(evaluateBucket(rule, untilWindowEnd, now, 'peek').allowed).toBe(false);
  });

  it('keine Dauersperre: abgelaufene Sperren und Fenster zählen nicht mehr', () => {
    const state = { windowStart: secondsAgo(901), count: 99, blockedUntil: secondsAgo(1) };
    expect(evaluateBucket(rule, state, now, 'peek')).toEqual({
      allowed: true,
      remaining: 5,
      retryAfterSeconds: 0,
    });
  });

  it('Schlüssel: SHA-256 über Regel und Schlüssel – kein Klartext', () => {
    const hash = bucketKeyHash(RATE_LIMITS.loginAccount, 'erika@example.test');
    expect(hash).toHaveLength(32);
    expect(hash.toString('latin1')).not.toContain('erika');
    expect(hash.equals(bucketKeyHash(RATE_LIMITS.loginAccount, 'erika@example.test'))).toBe(true);
    expect(hash.equals(bucketKeyHash(RATE_LIMITS.loginIp, 'erika@example.test'))).toBe(false);
    expect(hash.equals(bucketKeyHash(RATE_LIMITS.loginAccount, 'max@example.test'))).toBe(false);
  });
});

describe('progressive Verzögerung nach Fehlversuchen', () => {
  it('verdoppelt sich je Fehlversuch, höchstens 3 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 50].map(failureDelayMs)).toEqual([
      0, 250, 500, 1000, 2000, 3000, 3000, 3000,
    ]);
  });
});
