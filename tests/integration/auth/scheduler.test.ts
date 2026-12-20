/**
 * Scheduler-Läufer und Aufräum-Jobs (AP-B1): Advisory-Lock je Job, Fehler beenden den
 * Scheduler nicht, abgelaufene Sessions/Einmal-Tokens/Rate-Limit-Buckets werden gelöscht.
 */
import { createHash, randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { rateLimiter } from '@/server/auth/rate-limiter';
import { sessionService } from '@/server/auth/session-service';
import { getDb, getPool } from '@/server/db/client';
import { rateLimitBuckets, sessions, userTokens } from '@/server/db/schema';
import { withAdvisoryLock } from '@/server/repo/scheduler-repo';
import { SCHEDULED_JOBS, type ScheduledJob } from '@/server/scheduler';
import { rateLimitCleanupJob } from '@/server/scheduler/jobs/rate-limit-cleanup';
import { sessionCleanupJob } from '@/server/scheduler/jobs/session-cleanup';
import { jobLockName, runJobOnce, startScheduler, stopScheduler } from '@/server/scheduler/runner';
import { createUser } from '@tests/factories';
import { ageRateLimits, clearRateLimits } from './support';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const job = (overrides: Partial<ScheduledJob> = {}): ScheduledJob => ({
  name: `test-${randomBytes(4).toString('hex')}`,
  intervalSeconds: 1,
  owner: 'Test',
  run: async () => undefined,
  ...overrides,
});

afterEach(() => {
  stopScheduler();
});

describe('Advisory-Lock', () => {
  it('führt die Funktion unter der Sperre aus und gibt sie danach frei', async () => {
    const name = `ipam_job_test_${randomBytes(4).toString('hex')}`;
    const isFree = async () => {
      const [rows] = await getPool().query(`SELECT IS_FREE_LOCK(?) AS free`, [name]);
      return Number((rows as { free: number }[])[0]!.free) === 1;
    };
    let heldDuringRun = false;
    expect(
      await withAdvisoryLock(name, async () => {
        heldDuringRun = !(await isFree());
      }),
    ).toBe(true);
    expect(heldDuringRun).toBe(true);
    expect(await isFree()).toBe(true);
  });

  it('zwei Instanzen gleichzeitig: nur eine arbeitet, die andere überspringt', async () => {
    const name = `ipam_job_test_${randomBytes(4).toString('hex')}`;
    let running = 0;
    let maxParallel = 0;
    let runs = 0;
    const work = async () => {
      running++;
      runs++;
      maxParallel = Math.max(maxParallel, running);
      await sleep(150);
      running--;
    };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => withAdvisoryLock(name, work)),
    );
    expect(maxParallel).toBe(1);
    expect(results.filter(Boolean)).toHaveLength(runs);
    expect(runs).toBeGreaterThanOrEqual(1);
    expect(runs).toBeLessThan(5);
    // Danach ist die Sperre wieder frei.
    expect(await withAdvisoryLock(name, async () => undefined)).toBe(true);
  });

  it('gibt die Sperre auch nach einem Fehler frei', async () => {
    const name = `ipam_job_test_${randomBytes(4).toString('hex')}`;
    await expect(
      withAdvisoryLock(name, async () => {
        throw new Error('kaputt');
      }),
    ).rejects.toThrow('kaputt');
    expect(await withAdvisoryLock(name, async () => undefined)).toBe(true);
  });

  it('lehnt ungültige Lock-Namen ab', async () => {
    await expect(
      withAdvisoryLock("x'; DROP TABLE users; --", async () => undefined),
    ).rejects.toThrow();
  });
});

describe('runJobOnce', () => {
  it('Lock-Name ipam_job_<name>', () => {
    expect(jobLockName({ name: 'session-cleanup' })).toBe('ipam_job_session_cleanup');
    expect(SCHEDULED_JOBS.map(jobLockName)).toContain('ipam_job_rate_limit_cleanup');
    expect(new Set(SCHEDULED_JOBS.map(jobLockName)).size).toBe(SCHEDULED_JOBS.length);
  });

  it('meldet ran/failed und wirft nie', async () => {
    let calls = 0;
    expect(await runJobOnce(job({ run: async () => void calls++ }))).toBe('ran');
    expect(calls).toBe(1);
    expect(
      await runJobOnce(
        job({
          run: async () => {
            throw new Error('Job kaputt');
          },
        }),
      ),
    ).toBe('failed');
  });

  it('überspringt, wenn der Job auf einer anderen Instanz läuft', async () => {
    const slow = job({
      run: async () => {
        await sleep(300);
      },
    });
    const first = runJobOnce(slow);
    await sleep(100);
    expect(await runJobOnce(slow)).toBe('skipped');
    expect(await first).toBe('ran');
  });
});

describe('startScheduler', () => {
  it('führt Jobs wiederholt aus; ein fehlschlagender Job stört die anderen nicht', async () => {
    let good = 0;
    let bad = 0;
    startScheduler({
      jobs: [
        job({ run: async () => void good++ }),
        job({
          run: async () => {
            bad++;
            throw new Error('immer kaputt');
          },
        }),
      ],
      initialDelayMs: () => 10,
    });
    await expect.poll(() => good, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
    expect(bad).toBeGreaterThanOrEqual(1);

    stopScheduler();
    await sleep(100);
    const after = good;
    await sleep(1_300);
    expect(good).toBe(after);
  });

  it('mehrfacher Start erzeugt keinen zweiten Läufer', async () => {
    let runs = 0;
    const counting = job({ intervalSeconds: 3600, run: async () => void runs++ });
    startScheduler({ jobs: [counting], initialDelayMs: () => 10 });
    startScheduler({ jobs: [counting], initialDelayMs: () => 10 });
    await expect.poll(() => runs, { timeout: 10_000 }).toBe(1);
    await sleep(200);
    expect(runs).toBe(1);
  });
});

describe('Aufräum-Jobs', () => {
  it('session-cleanup: abgelaufene Sessions und alte Einmal-Tokens verschwinden, laufende bleiben', async () => {
    await getDb().delete(sessions);
    const user = await createUser();
    const base = { authMethod: 'password', stage: 'active', ip: null, userAgent: null } as const;
    const keep = await sessionService.create({ ...base, userId: user.id });
    const expired = await sessionService.create({ ...base, userId: user.id });
    await getDb()
      .update(sessions)
      .set({ idleExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.id, expired.session.id));

    const day = 24 * 3600 * 1000;
    const token = (
      type: 'invite' | 'password_reset',
      expiresAt: Date,
      usedAt: Date | null = null,
    ) => ({
      userId: user.id,
      type,
      tokenHash: createHash('sha256').update(randomBytes(16)).digest(),
      expiresAt,
      usedAt,
    });
    await getDb()
      .insert(userTokens)
      .values([
        token('invite', new Date(Date.now() + 6 * day)), // offen – bleibt
        token('password_reset', new Date(Date.now() - 3600_000)), // gerade abgelaufen – bleibt (Karenz)
        token('password_reset', new Date(Date.now() - 2 * day)), // lange abgelaufen – weg
        token('invite', new Date(Date.now() + 6 * day), new Date(Date.now() - 2 * day)), // lange verbraucht – weg
        token('invite', new Date(Date.now() + 6 * day), new Date(Date.now() - 3600_000)), // frisch verbraucht – bleibt
      ]);

    expect(await runJobOnce(sessionCleanupJob)).toBe('ran');
    expect((await getDb().select().from(sessions)).map((s) => s.id)).toEqual([keep.session.id]);
    expect(
      await getDb().select().from(userTokens).where(eq(userTokens.userId, user.id)),
    ).toHaveLength(3);
    // Idempotent.
    expect(await runJobOnce(sessionCleanupJob)).toBe('ran');
    expect(await getDb().select().from(sessions)).toHaveLength(1);
  });

  it('rate-limit-cleanup: alte Buckets verschwinden, aktuelle bleiben', async () => {
    await clearRateLimits();
    const rule = { name: 'test:cleanup', limit: 5, windowSeconds: 60 };
    await rateLimiter.hit(rule, 'alt');
    await ageRateLimits(25 * 3600);
    await rateLimiter.hit(rule, 'neu');
    expect(await runJobOnce(rateLimitCleanupJob)).toBe('ran');
    expect(await getDb().select().from(rateLimitBuckets)).toHaveLength(1);
    expect((await rateLimiter.peek(rule, 'neu')).remaining).toBe(4);
  });

  it('die Jobs sind registriert', async () => {
    expect(SCHEDULED_JOBS).toContain(sessionCleanupJob);
    expect(SCHEDULED_JOBS).toContain(rateLimitCleanupJob);
    expect(sessionCleanupJob).toMatchObject({ name: 'session-cleanup', owner: 'AP-B1' });
    await getDb().execute(sql`SELECT 1`);
  });
});
