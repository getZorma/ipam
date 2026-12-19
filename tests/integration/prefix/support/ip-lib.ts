/**
 * Überbrückung für AP-01 (ARBEITSPAKETE.md, AP-07 „Mocks“): Solange die Algorithmen in
 * `src/lib/ip/algorithms.ts` noch `not implemented: AP-01` werfen, springt hier eine schlichte
 * Referenz-Implementierung ein. Sobald AP-01 gemergt ist, läuft automatisch der echte Code –
 * die Tests prüfen dann die echte Bibliothek mit.
 *
 * Einbinden (je Testdatei, wird von Vitest nach oben gezogen):
 *
 *   vi.mock('@/lib/ip', async (importOriginal) =>
 *     (await import('@tests/integration/prefix/support/ip-lib')).withAlgorithmFallback(
 *       await importOriginal(),
 *     ),
 *   );
 */
import { bitLength, hostMask, makePrefix, maxValue } from '@/lib/ip/core';
import type { FreeBlockStrategy, IpAddress, IpFamily, IpPrefix, IpRange } from '@/lib/ip/types';

function usableRange(network: IpPrefix): IpRange {
  const bits = bitLength(network.family);
  if (network.prefixLen >= bits - 1) {
    return { family: network.family, start: network.start, end: network.end };
  }
  return {
    family: network.family,
    start: network.start + 1n,
    end: network.family === 4 ? network.end - 1n : network.end,
  };
}

function usableSize(network: IpPrefix): bigint {
  const range = usableRange(network);
  return range.end - range.start + 1n;
}

function isReservedHostAddress(network: IpPrefix, address: IpAddress): boolean {
  if (network.family !== address.family) return false;
  if (network.prefixLen >= bitLength(network.family) - 1) return false;
  if (address.value === network.start) return true;
  return network.family === 4 && address.value === network.end;
}

function alignUp(family: IpFamily, value: bigint, prefixLen: number): bigint | null {
  const mask = hostMask(family, prefixLen);
  const aligned = (value + mask) & ~mask;
  return aligned > maxValue(family) ? null : aligned;
}

function rangeToPrefixes(range: IpRange): IpPrefix[] {
  const bits = bitLength(range.family);
  const result: IpPrefix[] = [];
  let cursor = range.start;
  while (cursor <= range.end) {
    let len = bits;
    while (len > 0) {
      const candidate = makePrefix(range.family, cursor, len - 1);
      if (candidate.start !== cursor || candidate.end > range.end) break;
      len--;
    }
    const block = makePrefix(range.family, cursor, len);
    result.push(block);
    cursor = block.end + 1n;
  }
  return result;
}

function gaps(container: IpPrefix, children: readonly IpRange[]): IpRange[] {
  const sorted = [...children].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  const result: IpRange[] = [];
  let cursor = container.start;
  for (const child of sorted) {
    if (child.start > cursor) {
      result.push({ family: container.family, start: cursor, end: child.start - 1n });
    }
    if (child.end + 1n > cursor) cursor = child.end + 1n;
  }
  if (cursor <= container.end) {
    result.push({ family: container.family, start: cursor, end: container.end });
  }
  return result;
}

function findFreeBlocks(container: IpPrefix, children: readonly IpRange[]): IpPrefix[] {
  return gaps(container, children).flatMap(rangeToPrefixes);
}

function nextFreePrefixes(
  container: IpPrefix,
  children: readonly IpRange[],
  prefixLen: number,
  count: number,
  strategy: FreeBlockStrategy = 'first_fit',
): IpPrefix[] {
  const size = hostMask(container.family, prefixLen) + 1n;
  let candidates = gaps(container, children);
  if (strategy === 'best_fit') {
    candidates = [...candidates].sort((a, b) => {
      const sizeA = a.end - a.start;
      const sizeB = b.end - b.start;
      if (sizeA !== sizeB) return sizeA < sizeB ? -1 : 1;
      return a.start < b.start ? -1 : 1;
    });
  }
  const result: IpPrefix[] = [];
  for (const gap of candidates) {
    let start = alignUp(container.family, gap.start, prefixLen);
    while (start !== null && start + size - 1n <= gap.end && result.length < count) {
      result.push(makePrefix(container.family, start, prefixLen));
      start += size;
    }
    if (result.length >= count) break;
  }
  return result;
}

function splitPrefix(prefix: IpPrefix, newPrefixLen: number, limit = 1024): IpPrefix[] {
  if (newPrefixLen <= prefix.prefixLen || newPrefixLen > bitLength(prefix.family)) {
    throw new RangeError(`Ungültige Präfixlänge /${newPrefixLen}`);
  }
  const count = 1n << BigInt(newPrefixLen - prefix.prefixLen);
  if (count > BigInt(limit)) throw new RangeError(`Mehr als ${limit} Kinder`);
  const size = hostMask(prefix.family, newPrefixLen) + 1n;
  return Array.from({ length: Number(count) }, (_, index) =>
    makePrefix(prefix.family, prefix.start + BigInt(index) * size, newPrefixLen),
  );
}

const reference = {
  usableRange,
  usableSize,
  isReservedHostAddress,
  alignUp,
  rangeToPrefixes,
  findFreeBlocks,
  nextFreePrefixes,
  splitPrefix,
};

type AnyFn = (...args: never[]) => unknown;

/** Ruft die echte Funktion; nur der AP-01-Stub wird durch die Referenz ersetzt. */
function withFallback<F extends AnyFn>(real: F, fallback: F): F {
  return ((...args: Parameters<F>) => {
    try {
      return real(...args);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('not implemented: AP-01')) {
        return fallback(...args);
      }
      throw error;
    }
  }) as F;
}

export function withAlgorithmFallback<T extends object>(actual: T): T {
  const patched: Record<string, unknown> = { ...(actual as Record<string, unknown>) };
  for (const [name, fallback] of Object.entries(reference)) {
    const real = (actual as Record<string, unknown>)[name];
    patched[name] =
      typeof real === 'function' ? withFallback(real as AnyFn, fallback as AnyFn) : fallback;
  }
  return patched as T;
}
