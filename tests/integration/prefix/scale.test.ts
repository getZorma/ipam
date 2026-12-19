/**
 * AP-07 – Auslegung auf einige 10 000 Prefixe: Elternsuche, Kinder, Nachfahren und Listen
 * laufen über die Indizes (EXPLAIN), nicht über Tabellenscans.
 */
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { candidateAncestors, parsePrefix } from '@/lib/ip';
import { systemVisibility } from '@/server/authz/visibility';
import { ipToBuffer } from '@/server/db/binary';
import { getDb, getPool } from '@/server/db/client';
import { candidateLookupQuery, listPrefixRecords } from '@/server/repo/prefix-repo';
import { prefixService } from '@/server/services/prefix';
import { createContainer, staffActor } from '@tests/factories';
import { parentMap, prefixByCidr } from './support/helpers';

vi.mock('@/lib/ip', async (importOriginal) =>
  (await import('./support/ip-lib')).withAlgorithmFallback(await importOriginal<object>()),
);

const admin = staffActor('netadmin');
const TOTAL = 30_000;
let rootId: number;

interface ExplainRow {
  table: string;
  type: string;
  key: string | null;
  rows: number | string | null;
  Extra: string | null;
}

async function explain(query: { sql: string; params: unknown[] }): Promise<ExplainRow[]> {
  const [rows] = await getPool().query(`EXPLAIN ${query.sql}`, query.params);
  return rows as ExplainRow[];
}

beforeAll(async () => {
  const root = await createContainer('10.0.0.0/8');
  rootId = root.id;
  // 30 000 Netze 10.0.0.0/24 … 10.117.47.0/24 flach unter der Wurzel (Sequence-Engine).
  await getDb().execute(sql`
    INSERT INTO prefixes (family, ip_start, ip_end, prefix_len, cidr, kind, parent_id)
    SELECT 4,
           UNHEX(LPAD(HEX(167772160 + seq * 256), 32, '0')),
           UNHEX(LPAD(HEX(167772160 + seq * 256 + 255), 32, '0')),
           24,
           CONCAT(INET_NTOA(167772160 + seq * 256), '/24'),
           'network',
           ${rootId}
      FROM seq_0_to_29999`);
  await getDb().execute(sql`ANALYZE TABLE prefixes`);
});

describe(`Abfragepläne bei ${TOTAL} Prefixen`, () => {
  it('Elternsuche: Punktabfragen über die Kandidaten, kein Bereichsscan', async () => {
    const prefix = parsePrefix('10.77.3.64/26');
    const points = [prefix, ...candidateAncestors(prefix)].map((c) => ({
      start: ipToBuffer(c.family, c.start),
      prefixLen: c.prefixLen,
    }));
    expect(points).toHaveLength(27);
    const [plan] = await explain(candidateLookupQuery(getDb(), 4, points).toSQL());
    console.info('Elternsuche:', plan);
    expect(plan!.type).toBe('range');
    expect(['prefixes_range_live_uq', 'prefixes_range_idx']).toContain(plan!.key);
    // Höchstens ein Treffer je Kandidat – weit entfernt von einem Scan über 30 000 Zeilen.
    expect(Number(plan!.rows)).toBeLessThanOrEqual(points.length * 2);

    const rows = await candidateLookupQuery(getDb(), 4, points);
    expect(rows.map((r) => r.cidr).sort()).toEqual(['10.0.0.0/8', '10.77.3.0/24']);
  });

  it('Kinder über parent_id, Nachfahren und Listen über den Bereichsindex', async () => {
    const [children] = await explain({
      sql: 'SELECT ip_start, ip_end, prefix_len FROM prefixes WHERE parent_id = ? AND live = 1 ORDER BY ip_start',
      params: [999_999],
    });
    expect(children!.key).toBe('prefixes_parent_idx');

    const block = parsePrefix('10.77.0.0/16');
    const [descendants] = await explain({
      sql: 'SELECT id FROM prefixes WHERE family = 4 AND live = 1 AND ip_start BETWEEN ? AND ? AND prefix_len > ?',
      params: [ipToBuffer(4, block.start), ipToBuffer(4, block.end), 16],
    });
    console.info('Nachfahren:', descendants);
    expect(descendants!.type).toBe('range');
    expect(Number(descendants!.rows)).toBeLessThan(1000);
  });

  it('blättert tief in der Liste, ohne die Tabelle zu durchlaufen', async () => {
    const first = await prefixService.list(admin, { limit: 50 });
    expect(first.items[0]!.cidr).toBe('10.0.0.0/8');
    expect(first.items).toHaveLength(50);

    const started = performance.now();
    const deep = await listPrefixRecords(
      getDb(),
      systemVisibility('test'),
      {},
      {
        limit: 51,
        cursor: {
          f: 4,
          s: ipToBuffer(4, parsePrefix('10.100.0.0/24').start).toString('hex'),
          l: 24,
          i: Number.MAX_SAFE_INTEGER,
        },
      },
    );
    const elapsed = performance.now() - started;
    expect(deep[0]!.row.cidr).toBe('10.100.1.0/24');
    expect(deep).toHaveLength(51);
    console.info(`Seite ab 10.100.0.0/24: ${elapsed.toFixed(1)} ms`);
    expect(elapsed).toBeLessThan(500);

    const within = await prefixService.list(admin, { limit: 500, within: '10.50.0.0/22' });
    expect(within.items.map((p) => p.cidr)).toEqual([
      '10.50.0.0/24',
      '10.50.1.0/24',
      '10.50.2.0/24',
      '10.50.3.0/24',
    ]);
    const containing = await prefixService.list(admin, { limit: 500, contains: '10.99.7.200' });
    expect(containing.items.map((p) => p.cidr)).toEqual(['10.0.0.0/8', '10.99.7.0/24']);
  });
});

describe('Strukturänderungen bei vielen Prefixen', () => {
  it('ein neuer Container nimmt 256 bestehende Netze in einem Schritt auf', async () => {
    const started = performance.now();
    const container = await prefixService.createContainer(admin, {
      cidr: '10.77.0.0/16',
      status: 'active',
    });
    const elapsed = performance.now() - started;
    console.info(`Container über 256 Netzen: ${elapsed.toFixed(0)} ms`);
    expect(elapsed).toBeLessThan(5000);
    expect(container.parentId).toBe(rootId);

    const [counts] = (await getDb().execute(
      sql`SELECT COUNT(*) AS n FROM prefixes WHERE parent_id = ${container.id}`,
    )) as unknown as [{ n: number }[]];
    expect(Number(counts[0]!.n)).toBe(256);
    expect((await prefixByCidr('10.76.255.0/24'))!.parentId).toBe(rootId);
    expect((await prefixByCidr('10.78.0.0/24'))!.parentId).toBe(rootId);

    const dto = await prefixService.get(admin, container.id);
    expect(dto).toMatchObject({
      childCount: 256,
      usage: { unit: 'children', used: '65536', total: '65536', percent: 100 },
    });
    expect(await prefixService.freeBlocks(admin, container.id)).toEqual([]);
    expect(
      await prefixService.nextFree(admin, rootId, {
        prefixLen: 24,
        count: 2,
        strategy: 'first_fit',
      }),
    ).toEqual([
      { cidr: '10.117.48.0/24', prefixLen: 24, size: '256' },
      { cidr: '10.117.49.0/24', prefixLen: 24, size: '256' },
    ]);
  });

  it('löscht den Container wieder – die Netze rücken auf', async () => {
    const container = (await prefixByCidr('10.77.0.0/16'))!;
    await prefixService.remove(admin, container.id, { version: container.version });
    expect((await prefixByCidr('10.77.9.0/24'))!.parentId).toBe(rootId);
    const map = await parentMap(4);
    expect(Object.keys(map)).toHaveLength(TOTAL + 1);
  });
});
