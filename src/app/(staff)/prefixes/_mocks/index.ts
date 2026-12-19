/**
 * Mock-Daten der Prefix-Seiten (docs/ARBEITSPAKETE.md §0.5). Nur über `withMockFallback`
 * erreichbar; Welle 3 entfernt dieses Verzeichnis.
 */
import type { FreeBlockDto, PrefixStaffDto, UsageDto } from '@/server/contracts/prefixes';
import { mockPrefixes } from '@/server/mocks/fixtures';

export { mockPrefixes };

export const mockChildren = (parentId: number | null, family?: 4 | 6): PrefixStaffDto[] =>
  mockPrefixes.filter(
    (p) => p.parentId === parentId && (family === undefined || p.family === family),
  );

export const mockAncestors = (id: number): PrefixStaffDto[] => {
  const chain: PrefixStaffDto[] = [];
  let current = mockPrefixes.find((p) => p.id === id);
  while (current?.parentId != null) {
    const parent = mockPrefixes.find((p) => p.id === current!.parentId);
    if (!parent) break;
    chain.unshift(parent);
    current = parent;
  }
  return chain;
};

export const mockFreeBlocks = (cidr: string): FreeBlockDto[] =>
  cidr.includes(':')
    ? [{ cidr: '2001:db8:2::/47', prefixLen: 47, size: '36893488147419103232' }]
    : [
        { cidr: '10.1.4.0/22', prefixLen: 22, size: '1024' },
        { cidr: '10.1.8.0/21', prefixLen: 21, size: '2048' },
        { cidr: '10.1.16.0/20', prefixLen: 20, size: '4096' },
      ];

export const mockUsage = (prefix: PrefixStaffDto): UsageDto =>
  prefix.usage ?? { unit: 'count', used: '0', total: null, percent: null };

export const mockNextFree = (cidr: string, prefixLen: number, count: number): FreeBlockDto[] => {
  const size = String(2 ** (32 - prefixLen));
  const base = cidr.includes(':') ? null : cidr.split('.').slice(0, 2).join('.');
  return Array.from({ length: Math.min(count, 4) }, (_, i) => ({
    cidr: base
      ? `${base}.${(4 + i * (2 ** (32 - prefixLen) / 256 || 1)) % 256}.0/${prefixLen}`
      : `2001:db8:2:${i}::/${prefixLen}`,
    prefixLen,
    size,
  }));
};

export const mockTrash: PrefixStaffDto[] = [
  {
    ...mockPrefixes[3]!,
    id: 101,
    cidr: '10.1.9.0/24',
    name: 'Altes Testnetz',
    customer: null,
    effectiveCustomer: null,
    deletedAt: '2026-12-15T10:12:00.000Z',
  },
  {
    ...mockPrefixes[1]!,
    id: 102,
    cidr: '10.9.0.0/16',
    name: 'Ehemaliger Container',
    site: null,
    deletedAt: '2026-12-10T07:45:00.000Z',
  },
];
