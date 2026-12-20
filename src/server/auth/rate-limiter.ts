/**
 * Rate-Limit und Brute-Force-Schutz (Plan B §1.7) – Besitzer AP-B1.
 *
 * Zähler liegen in `rate_limit_buckets` und werden atomar per Upsert erhöht – das Limit gilt
 * damit über alle Replikate hinweg. Sperren laufen immer von selbst ab (keine Dauersperre).
 *
 * Zählweisen:
 * - {@link RateLimiter.hit}: Anfragen zählen. `limit` Treffer je Fenster sind erlaubt, der
 *   nächste wird abgelehnt (API-Token, Update-Check, Backups …).
 * - {@link LoginRateLimiter.attempt} + {@link LoginRateLimiter.forgive}: Versuche zählen,
 *   BEVOR geprüft wird (Passwort, Re-Auth). So lassen sich auch mit parallelen Requests nie
 *   mehr als `limit` Versuche je Fenster prüfen; ein erfolgreicher Versuch wird anschließend
 *   zurückgenommen – gezählt bleiben nur Fehlversuche.
 * - {@link LoginRateLimiter.fail}: einen Fehlversuch nachträglich zählen; mit dem `limit`-ten
 *   beginnt die Sperre.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import type { RateLimitResult, RateLimitRule, RateLimiter } from '../contracts/auth';
import {
  type BucketState,
  decrementBucket,
  deleteBucket,
  deleteExpiredBuckets,
  hitBucket,
  readBucket,
} from '../repo/auth/rate-limit-repo';

/** Buckets älter als das längste denkbare Fenster werden vom Aufräum-Job gelöscht. */
const PURGE_AFTER_SECONDS = 24 * 3600;

export interface AttemptResult extends RateLimitResult {
  /** Zählerstand im laufenden Fenster einschließlich dieses Versuchs. */
  count: number;
  /**
   * Dieser Versuch ist der erste abgelehnte des Fensters – er hat die Sperre ausgelöst.
   * Bei parallelen Versuchen trifft das auf genau einen zu.
   */
  justBlocked: boolean;
}

export interface LoginRateLimiter extends RateLimiter {
  /**
   * Zählt einen Versuch vor der Prüfung. `allowed` = dieser Versuch darf geprüft werden
   * (höchstens `limit` je Fenster). Erfolgreiche Versuche mit {@link forgive} zurücknehmen.
   */
  attempt(rule: RateLimitRule, key: string): Promise<AttemptResult>;
  /** Nimmt einen mit {@link attempt} gezählten Versuch zurück. */
  forgive(rule: RateLimitRule, key: string): Promise<void>;
  /**
   * Zählt einen Fehlversuch nachträglich. `allowed` = weitere Versuche sind noch möglich; mit
   * dem `limit`-ten Fehlversuch beginnt die Sperre.
   */
  fail(rule: RateLimitRule, key: string): Promise<RateLimitResult>;
}

/** SHA-256 über `<regel>:<schlüssel>` – Klartext (E-Mail, IP) steht nicht in der Tabelle. */
export function bucketKeyHash(rule: RateLimitRule, key: string): Buffer {
  return createHash('sha256').update(`${rule.name}:${key}`, 'utf8').digest();
}

function assertRule(rule: RateLimitRule): void {
  if (!Number.isInteger(rule.limit) || rule.limit < 1) {
    throw new Error(`Rate-Limit-Regel ${rule.name}: limit muss >= 1 sein`);
  }
  if (!Number.isInteger(rule.windowSeconds) || rule.windowSeconds < 1) {
    throw new Error(`Rate-Limit-Regel ${rule.name}: windowSeconds muss >= 1 sein`);
  }
}

const secondsUntil = (target: Date, now: Date): number =>
  Math.max(1, Math.ceil((target.getTime() - now.getTime()) / 1000));

/** Auswertung eines Bucket-Stands – rein, ohne Datenbank testbar. */
export function evaluateBucket(
  rule: RateLimitRule,
  state: BucketState | null,
  now: Date,
  mode: 'hit' | 'fail' | 'peek',
): RateLimitResult {
  if (!state) return { allowed: true, remaining: rule.limit, retryAfterSeconds: 0 };

  let blocked = state.blockedUntil !== null && state.blockedUntil.getTime() > now.getTime();
  if (blocked && mode === 'hit' && state.count <= rule.limit) {
    // Der Zählerstand stammt exakt aus diesem Treffer, die Sperre aus dem Rücklesen. Hat ein
    // paralleler Treffer sie erst in diesem Fenster ausgelöst, gilt sie für diesen (noch
    // innerhalb des Limits liegenden) Treffer nicht – nur Sperren aus einem früheren Fenster.
    const blockStart =
      rule.blockSeconds === undefined
        ? state.windowStart.getTime()
        : state.blockedUntil!.getTime() - rule.blockSeconds * 1000;
    if (blockStart >= state.windowStart.getTime()) blocked = false;
  }
  if (blocked) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: secondsUntil(state.blockedUntil!, now),
    };
  }

  const windowEnd = new Date(state.windowStart.getTime() + rule.windowSeconds * 1000);
  if (windowEnd.getTime() <= now.getTime()) {
    // Fenster abgelaufen: der Stand zählt nicht mehr.
    return { allowed: true, remaining: rule.limit, retryAfterSeconds: 0 };
  }

  const remaining = Math.max(0, rule.limit - state.count);
  // hit: dieser Treffer war erlaubt, solange der Zähler das Limit nicht übersteigt.
  // fail/peek: weitere Versuche sind erlaubt, solange das Limit nicht erreicht ist.
  const allowed = mode === 'hit' ? state.count <= rule.limit : state.count < rule.limit;
  return {
    allowed,
    remaining: allowed ? remaining : 0,
    retryAfterSeconds: allowed ? 0 : secondsUntil(windowEnd, now),
  };
}

export const rateLimiter: LoginRateLimiter = {
  async hit(rule, key) {
    assertRule(rule);
    const now = new Date();
    const state = await hitBucket({
      keyHash: bucketKeyHash(rule, key),
      now,
      windowSeconds: rule.windowSeconds,
      blockAtCount: rule.limit + 1,
      blockSeconds: rule.blockSeconds ?? null,
    });
    return evaluateBucket(rule, state, now, 'hit');
  },

  async attempt(rule, key) {
    assertRule(rule);
    const now = new Date();
    const state = await hitBucket({
      keyHash: bucketKeyHash(rule, key),
      now,
      windowSeconds: rule.windowSeconds,
      blockAtCount: rule.limit + 1,
      blockSeconds: rule.blockSeconds ?? null,
    });
    return {
      ...evaluateBucket(rule, state, now, 'hit'),
      count: state.count,
      justBlocked: state.count === rule.limit + 1,
    };
  },

  async forgive(rule, key) {
    await decrementBucket(bucketKeyHash(rule, key));
  },

  async fail(rule, key) {
    assertRule(rule);
    const now = new Date();
    const state = await hitBucket({
      keyHash: bucketKeyHash(rule, key),
      now,
      windowSeconds: rule.windowSeconds,
      blockAtCount: rule.limit,
      blockSeconds: rule.blockSeconds ?? null,
    });
    return evaluateBucket(rule, state, now, 'fail');
  },

  async peek(rule, key) {
    assertRule(rule);
    const now = new Date();
    return evaluateBucket(rule, await readBucket(bucketKeyHash(rule, key)), now, 'peek');
  },

  async reset(rule, key) {
    await deleteBucket(bucketKeyHash(rule, key));
  },

  async purgeExpired() {
    const now = new Date();
    return deleteExpiredBuckets(new Date(now.getTime() - PURGE_AFTER_SECONDS * 1000), now);
  },
};
