/**
 * Zähler für Brute-Force-Schutz in `rate_limit_buckets` (Plan B §1.7) – Besitzer AP-B1.
 *
 * Ein Treffer ist genau eine Anweisung (`INSERT … ON DUPLICATE KEY UPDATE`) und damit atomar:
 * Parallele Requests – auch aus mehreren Replikaten – können das Limit nicht unterlaufen.
 * Kein Redis nötig. Der Schlüssel ist SHA-256 über `<regel>:<schlüssel>`; Klartext (E-Mail,
 * IP) steht nicht in der Tabelle.
 */
import 'server-only';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { type DbOrTx, getDb } from '../../db/client';
import { rateLimitBuckets } from '../../db/schema';

export interface BucketState {
  windowStart: Date;
  count: number;
  blockedUntil: Date | null;
}

export interface BucketHit {
  keyHash: Buffer;
  now: Date;
  windowSeconds: number;
  /** Zählerstand, ab dem gesperrt wird (Treffer: `limit + 1`, Fehlversuche: `limit`). Mindestens 1. */
  blockAtCount: number;
  /** Sperrdauer ab dem auslösenden Treffer; `null` = bis zum Ende des laufenden Fensters. */
  blockSeconds: number | null;
}

/**
 * Zählt einen Treffer und liefert den Stand danach.
 *
 * Jede Zuweisung liest nur Spalten, die in derselben Anweisung noch nicht zugewiesen wurden –
 * das Ergebnis ist damit unabhängig davon, ob MariaDB die Zuweisungen nacheinander (Standard)
 * oder gleichzeitig (`sql_mode = SIMULTANEOUS_ASSIGNMENT`) auswertet:
 *   1. `blocked_until`  – aus altem `count`, altem `window_start`, altem `blocked_until`
 *   2. `count`          – aus altem `window_start`, altem `count`
 *   3. `window_start`   – aus altem `window_start`
 * Ein abgelaufenes Fenster beginnt bei 1 neu; eine laufende Sperre wird nie verlängert
 * (keine Dauersperre durch fortgesetzte Versuche).
 */
export async function hitBucket(hit: BucketHit, db: DbOrTx = getDb()): Promise<BucketState> {
  if (!Number.isInteger(hit.blockAtCount) || hit.blockAtCount < 1) {
    throw new Error('rate-limit: blockAtCount muss >= 1 sein');
  }
  const { now, windowSeconds } = hit;
  const windowExpiredBefore = new Date(now.getTime() - windowSeconds * 1000);
  const blockFromNow = new Date(now.getTime() + (hit.blockSeconds ?? windowSeconds) * 1000);
  const initialBlock = hit.blockAtCount <= 1 ? blockFromNow : null;

  const expired = sql`(\`window_start\` <= ${windowExpiredBefore})`;
  const nextCount = sql`IF(${expired}, 1, \`count\` + 1)`;
  const blockUntil =
    hit.blockSeconds === null
      ? sql`IF(${expired}, ${blockFromNow}, \`window_start\` + INTERVAL ${windowSeconds} SECOND)`
      : sql`${blockFromNow}`;

  // `LAST_INSERT_ID(ausdruck)` liefert den neuen Zählerstand dieser Anweisung zurück – exakt,
  // auch wenn parallel weitere Treffer gezählt werden. Beim ersten Treffer (INSERT) bleibt der
  // Wert 0, der Stand ist dann 1.
  const [result] = await db.execute(sql`
    INSERT INTO \`rate_limit_buckets\` (\`key_hash\`, \`window_start\`, \`count\`, \`blocked_until\`)
    VALUES (${hit.keyHash}, ${now}, 1, ${initialBlock})
    ON DUPLICATE KEY UPDATE
      \`blocked_until\` = CASE
        WHEN \`blocked_until\` > ${now} THEN \`blocked_until\`
        WHEN ${nextCount} >= ${hit.blockAtCount} THEN ${blockUntil}
        ELSE NULL
      END,
      \`count\` = LAST_INSERT_ID(${nextCount}),
      \`window_start\` = IF(${expired}, ${now}, \`window_start\`)
  `);
  const header = result as unknown as { affectedRows: number; insertId: number };
  // affectedRows: 1 = eingefügt, 2 = aktualisiert (0 = unverändert kommt hier nicht vor).
  const count = header.affectedRows === 1 ? 1 : Number(header.insertId);
  const state = await readBucket(hit.keyHash, db);
  if (!state) {
    // Zwischen Upsert und Lesen aufgeräumt (Löschlauf) – der Treffer zählt als erster im Fenster.
    return { windowStart: now, count: 1, blockedUntil: initialBlock };
  }
  // Fenster und Sperre aus der Zeile, der Zählerstand exakt aus dieser Anweisung.
  return count > 0 ? { ...state, count } : state;
}

/** Nimmt einen gezählten Treffer zurück (erfolgreicher Versuch zählt nicht als Fehlversuch). */
export async function decrementBucket(keyHash: Buffer, db: DbOrTx = getDb()): Promise<void> {
  await db
    .update(rateLimitBuckets)
    .set({ count: sql`IF(${rateLimitBuckets.count} > 0, ${rateLimitBuckets.count} - 1, 0)` })
    .where(eq(rateLimitBuckets.keyHash, keyHash));
}

export async function readBucket(
  keyHash: Buffer,
  db: DbOrTx = getDb(),
): Promise<BucketState | null> {
  const [row] = await db
    .select({
      windowStart: rateLimitBuckets.windowStart,
      count: rateLimitBuckets.count,
      blockedUntil: rateLimitBuckets.blockedUntil,
    })
    .from(rateLimitBuckets)
    .where(eq(rateLimitBuckets.keyHash, keyHash))
    .limit(1);
  return row ?? null;
}

export async function deleteBucket(keyHash: Buffer, db: DbOrTx = getDb()): Promise<void> {
  await db.delete(rateLimitBuckets).where(eq(rateLimitBuckets.keyHash, keyHash));
}

/** Löscht Buckets, deren Fenster vor `windowBefore` begann und deren Sperre abgelaufen ist. */
export async function deleteExpiredBuckets(
  windowBefore: Date,
  now: Date,
  db: DbOrTx = getDb(),
): Promise<number> {
  const [result] = await db
    .delete(rateLimitBuckets)
    .where(
      and(
        lt(rateLimitBuckets.windowStart, windowBefore),
        or(isNull(rateLimitBuckets.blockedUntil), lt(rateLimitBuckets.blockedUntil, now)),
      ),
    );
  return result.affectedRows;
}
