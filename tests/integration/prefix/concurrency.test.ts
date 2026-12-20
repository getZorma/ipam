/**
 * AP-07 – Nebenläufigkeit (A §1.4): Strukturänderungen je Adressfamilie laufen unter
 * `lockAddressSpace()` seriell. Parallele Aufrufe dürfen weder Duplikate noch eine
 * inkonsistente Hierarchie hinterlassen.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { containsRange, parsePrefix } from '@/lib/ip';
import { getDb } from '@/server/db/client';
import { prefixes } from '@/server/db/schema';
import { prefixService } from '@/server/services/prefix';
import { runTx } from '@/server/services/prefix/shared';
import { staffActor } from '@tests/factories';
import { parentMap, prefixByCidr, prefixById } from './support/helpers';

const admin = staffActor('netadmin');
const create = (cidr: string) => prefixService.createContainer(admin, { cidr, status: 'active' });

/** Abgelehnte Aufrufe als lesbare Texte (Fehlercode bzw. DB-Fehler) – für aussagekräftige Diffs. */
function rejections(results: readonly PromiseSettledResult<unknown>[]): string[] {
  return results
    .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    .map((r) => {
      const reason = r.reason as {
        code?: string;
        message?: string;
        cause?: { errno?: number; sqlMessage?: string };
      };
      return `${reason.code ?? ''} ${reason.cause?.errno ?? ''} ${reason.cause?.sqlMessage ?? reason.message ?? ''}`.trim();
    });
}

/** Erwartete Hierarchie: Elternteil = längster anderer Block, der den Prefix enthält. */
function expectedParents(cidrs: readonly string[]): Record<string, string | null> {
  const parsed = cidrs.map((cidr) => ({ cidr, prefix: parsePrefix(cidr) }));
  return Object.fromEntries(
    parsed.map(({ cidr, prefix }) => {
      const ancestors = parsed
        .filter((o) => o.cidr !== cidr && containsRange(o.prefix, prefix))
        .sort((a, b) => b.prefix.prefixLen - a.prefix.prefixLen);
      return [cidr, ancestors[0]?.cidr ?? null];
    }),
  );
}

describe('parallele createContainer', () => {
  it('derselbe Block 12-mal parallel ⇒ genau einer gewinnt', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => create('10.0.0.0/8')),
    );
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(11);
    expect(new Set(lost.map((r) => (r.reason as { code?: string }).code))).toEqual(
      new Set(['prefix_overlap']),
    );
    const rows = await getDb()
      .select()
      .from(prefixes)
      .where(and(eq(prefixes.cidr, '10.0.0.0/8'), isNull(prefixes.deletedAt)));
    expect(rows).toHaveLength(1);
  });

  it('verschachtelte Blöcke in beliebiger Reihenfolge ⇒ alle entstehen, Hierarchie stimmt (IPv4)', async () => {
    const cidrs = [
      '10.16.0.0/12',
      '10.16.0.0/16',
      '10.16.4.0/22',
      '10.16.4.0/24',
      '10.16.5.0/24',
      '10.16.5.128/25',
      '10.17.0.0/16',
      '10.17.1.0/24',
      '10.32.0.0/11',
      '10.48.0.0/16',
      '10.48.0.0/20',
      '10.48.0.0/24',
    ];
    const shuffled = [...cidrs].sort(() => Math.random() - 0.5);
    const results = await Promise.allSettled(shuffled.map(create));
    expect(rejections(results)).toEqual([]);
    expect(await parentMap(4)).toEqual(expectedParents(['10.0.0.0/8', ...cidrs]));
  });

  it('verschachtelte Blöcke parallel (IPv6) – unabhängig von gleichzeitigen IPv4-Änderungen', async () => {
    const v6 = [
      '2001:db8::/32',
      '2001:db8:a::/48',
      '2001:db8:a::/56',
      '2001:db8:a:1::/64',
      '2001:db8:a:100::/56',
      '2001:db8:b::/48',
      '2001:db8:b:ff00::/56',
    ];
    const v4 = ['10.64.0.0/10', '10.64.0.0/16', '10.64.1.0/24'];
    const all = [...v6, ...v4].sort(() => Math.random() - 0.5);
    const results = await Promise.allSettled(all.map(create));
    expect(rejections(results)).toEqual([]);
    expect(await parentMap(6)).toEqual(expectedParents(v6));
    const map4 = await parentMap(4);
    expect(map4['10.64.0.0/10']).toBe('10.0.0.0/8');
    expect(map4['10.64.0.0/16']).toBe('10.64.0.0/10');
    expect(map4['10.64.1.0/24']).toBe('10.64.0.0/16');
  });

  it('anlegen und löschen gleichzeitig ⇒ kein Kind hängt an einem gelöschten Elternteil', async () => {
    for (let round = 0; round < 8; round++) {
      const parent = await create(`10.${128 + round}.0.0/16`);
      const [removed, created] = await Promise.allSettled([
        prefixService.remove(admin, parent.id, { version: parent.version }),
        create(`10.${128 + round}.7.0/24`),
      ]);
      expect(removed.status).toBe('fulfilled');
      expect(created.status).toBe('fulfilled');
      const child = (await prefixByCidr(`10.${128 + round}.7.0/24`))!;
      const root = (await prefixByCidr('10.0.0.0/8'))!;
      expect(child.parentId).toBe(root.id);
      expect((await prefixById(parent.id)).deletedAt).not.toBeNull();
    }
    const [dangling] = (await getDb().execute(sql`
      SELECT COUNT(*) AS n FROM prefixes c JOIN prefixes p ON p.id = c.parent_id
       WHERE c.deleted_at IS NULL AND p.deleted_at IS NOT NULL`)) as unknown as [{ n: number }[]];
    expect(Number(dangling[0]!.n)).toBe(0);
  });

  it('parallele Änderungen mit derselben Version ⇒ genau eine gewinnt', async () => {
    const target = await create('10.200.0.0/16');
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) =>
        prefixService.updateContainer(admin, target.id, { version: 1, name: `Name ${i}` }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const codes = results
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map((r) => (r.reason as { code?: string }).code);
    expect(codes).toEqual(Array(7).fill('version_conflict'));
    expect((await prefixById(target.id)).version).toBe(2);
  });

  it('paralleles Aufteilen desselben Containers ⇒ genau einmal', async () => {
    const target = await create('10.201.0.0/22');
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        prefixService.split(admin, target.id, { prefixLen: 24, dryRun: false, version: 1 }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await prefixService.children(admin, target.id)).toHaveLength(4);
  });
});

describe('Snapshot-Konflikte (MariaDB-Fehler 1020)', () => {
  it('runTx wiederholt die Transaktion, wenn eine gelesene Zeile inzwischen geändert wurde', async () => {
    const target = await create('10.202.0.0/16');
    const [variables] = (await getDb().execute(
      sql`SELECT @@innodb_snapshot_isolation AS v`,
    )) as unknown as [{ v: number | string | null }[]];
    const snapshotIsolation = Number(variables[0]?.v ?? 0) === 1;

    let attempts = 0;
    await runTx(async (tx) => {
      attempts += 1;
      // Erstes Lesen öffnet den Snapshot der Transaktion.
      await tx.select().from(prefixes).where(eq(prefixes.id, target.id));
      if (attempts === 1) {
        // Eine andere Verbindung ändert die Zeile und committet – wie ein „Netz bearbeiten“
        // oder eine Adressänderung, die nicht denselben Adressraum sperrt.
        await getDb()
          .update(prefixes)
          .set({ name: 'von nebenan' })
          .where(eq(prefixes.id, target.id));
      }
      await tx
        .update(prefixes)
        .set({ description: 'aus der Transaktion' })
        .where(eq(prefixes.id, target.id));
    });

    // Mit Snapshot-Isolation (Standard ab MariaDB 11.6) scheitert der erste Versuch mit 1020 und
    // wird wiederholt; ohne sie überschreibt InnoDB stillschweigend und ein Versuch genügt.
    expect(attempts).toBe(snapshotIsolation ? 2 : 1);
    expect(await prefixById(target.id)).toMatchObject({
      name: 'von nebenan',
      description: 'aus der Transaktion',
    });
  });
});
