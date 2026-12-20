/**
 * Ersatz für `prefixService.allocate()/createContainer()/remove()` und
 * `networkService.createNetwork()`, solange AP-07/AP-08 nicht gemergt sind.
 *
 * Die Vertrags-Stubs sind Proxies (`notImplementedService`), auf denen `vi.spyOn` nicht greift –
 * die Tests ersetzen deshalb die Module per `vi.mock` und setzen die Implementierungen hier.
 * Schreibt über die Test-Factories direkt in die Datenbank.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { formatPrefix, makePrefix, overlaps, parsePrefix } from '@/lib/ip';
import type { NetworkStaffDto } from '@/server/contracts/networks';
import type { PrefixStaffDto } from '@/server/contracts/prefixes';
import { bufferToIp } from '@/server/db/binary';
import { getDb } from '@/server/db/client';
import { prefixes } from '@/server/db/schema';
import { ConflictError, NotFoundError } from '@/server/errors';
import { createContainer, createNetwork } from '@tests/factories';

async function prefixRow(id: number) {
  const [row] = await getDb().select().from(prefixes).where(eq(prefixes.id, id));
  return row!;
}

const asNetworkDto = (row: Awaited<ReturnType<typeof prefixRow>>) =>
  ({
    prefix: { id: row.id, cidr: row.cidr, version: row.version, family: row.family },
  }) as unknown as NetworkStaffDto;

/** Erste freie, ausgerichtete Lücke der Länge `prefixLen` unter den direkten Kindern. */
export async function fakeAllocate(
  _actor: unknown,
  containerId: number,
  input: { prefixLen: number; network: { name: string | null; role?: 'standard' | 'transfer' } },
): Promise<NetworkStaffDto> {
  const container = await prefixRow(containerId);
  if (!container || container.deletedAt) throw new NotFoundError('prefix');
  const family = container.family;
  const children = (
    await getDb()
      .select()
      .from(prefixes)
      .where(and(eq(prefixes.parentId, containerId), isNull(prefixes.deletedAt)))
  ).map((c) => ({
    family,
    start: bufferToIp(family, c.start),
    end: bufferToIp(family, c.end),
  }));
  const start = bufferToIp(family, container.start);
  const end = bufferToIp(family, container.end);
  const size = 1n << BigInt((family === 4 ? 32 : 128) - input.prefixLen);
  for (let cursor = start; cursor + size - 1n <= end; cursor += size) {
    const candidate = makePrefix(family, cursor, input.prefixLen);
    if (children.some((c) => overlaps(c, candidate))) continue;
    const row = await createNetwork(formatPrefix(candidate), {
      parentId: containerId,
      role: input.network.role ?? 'standard',
      name: input.network.name,
    });
    return asNetworkDto(row);
  }
  throw new ConflictError('prefix_exhausted');
}

export async function fakeCreateContainer(
  _actor: unknown,
  input: { cidr: string; name?: string | null },
): Promise<PrefixStaffDto> {
  const row = await createContainer(input.cidr, { name: input.name ?? null });
  return {
    id: row.id,
    family: row.family,
    cidr: row.cidr,
    prefixLen: row.prefixLen,
    kind: row.kind,
    version: row.version,
  } as unknown as PrefixStaffDto;
}

export async function fakeCreateNetwork(
  _actor: unknown,
  input: { cidr: string; name: string | null; role?: 'standard' | 'transfer' },
): Promise<NetworkStaffDto> {
  const p = parsePrefix(input.cidr);
  const clash = (await getDb().select().from(prefixes).where(isNull(prefixes.deletedAt))).find(
    (row) =>
      row.family === p.family &&
      row.kind === 'network' &&
      overlaps(
        {
          family: p.family,
          start: bufferToIp(p.family, row.start),
          end: bufferToIp(p.family, row.end),
        },
        p,
      ),
  );
  if (clash) throw new ConflictError('prefix_overlap');
  return asNetworkDto(await createNetwork(input.cidr, { role: input.role, name: input.name }));
}

export async function fakeRemove(_actor: unknown, id: number): Promise<void> {
  await getDb()
    .update(prefixes)
    .set({ deletedAt: new Date(), version: sql`${prefixes.version} + 1` })
    .where(eq(prefixes.id, id));
}
