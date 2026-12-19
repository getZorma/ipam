/** Fixtures für die Komponententests der Prefix-Oberfläche (DTO-Form, siehe contracts/prefixes). */
import { type Mock, vi } from 'vitest';
import type { PrefixStaffDto } from '@/server/contracts/prefixes';
import type { PrefixActions, PrefixCapabilities } from './types';

const stamp = {
  createdAt: '2026-12-01T08:00:00.000Z',
  createdBy: 1,
  updatedAt: '2026-12-10T09:30:00.000Z',
  updatedBy: 1,
};
const siteA = { id: 1, code: 'FRA1', name: 'Frankfurt 1' };

export const prefixFixture = (
  id: number,
  cidr: string,
  kind: 'container' | 'network',
  parentId: number | null,
  extra: Partial<PrefixStaffDto> = {},
): PrefixStaffDto => ({
  id,
  family: cidr.includes(':') ? 6 : 4,
  cidr,
  prefixLen: Number(cidr.split('/')[1]),
  kind,
  role: 'standard',
  name: null,
  description: null,
  status: 'active',
  parentId,
  site: null,
  customer: null,
  effectiveCustomer: null,
  internalNote: null,
  version: 3,
  deletedAt: null,
  ...stamp,
  ...extra,
});

export const rfc1918 = prefixFixture(1, '10.0.0.0/8', 'container', null, {
  name: 'RFC1918',
  childCount: 2,
  usage: { unit: 'children', used: '131072', total: '16777216', percent: 0.8 },
});
export const docV6 = prefixFixture(8, '2001:db8::/32', 'container', null, {
  name: 'Doku-Prefix',
  childCount: 1,
  usage: { unit: 'children', used: '1', total: '4294967296', percent: null },
});
export const emptyContainer = prefixFixture(20, '172.16.0.0/12', 'container', null, {
  childCount: 0,
});
export const fra = prefixFixture(2, '10.1.0.0/16', 'container', 1, {
  site: siteA,
  childCount: 1,
  usage: { unit: 'children', used: '768', total: '65536', percent: 90.4 },
});
export const networkA = prefixFixture(4, '10.1.1.0/24', 'network', 2, {
  site: siteA,
  name: 'Kunde A – Server',
  effectiveCustomer: { id: 1, label: 'Kunde A GmbH' },
  usage: { unit: 'addresses', used: '2', total: '254', percent: 0.8 },
});
export const networkV6 = prefixFixture(9, '2001:db8:1::/64', 'network', 8, {
  usage: { unit: 'count', used: '12', total: null, percent: null },
});

export const allCapabilities: PrefixCapabilities = {
  canWrite: true,
  canAllocate: true,
  canNextFree: true,
  canCreateNetwork: true,
};
export const readOnlyCapabilities: PrefixCapabilities = {
  canWrite: false,
  canAllocate: false,
  canNextFree: true,
  canCreateNetwork: false,
};

export const sites = [
  { id: 1, code: 'FRA1', name: 'Frankfurt 1' },
  { id: 2, code: 'BER1', name: 'Berlin 1' },
];

/** Action-Attrappen, die sinnvolle Erfolge liefern; einzelne Tests überschreiben sie. */
export function actionMocks(): { [K in keyof PrefixActions]: PrefixActions[K] & Mock } {
  return {
    loadChildren: vi.fn().mockResolvedValue({ ok: true, data: [fra] }),
    createContainer: vi.fn().mockResolvedValue({ ok: true, data: { mock: true } }),
    nextFree: vi.fn().mockResolvedValue({
      ok: true,
      data: [
        { cidr: '10.1.4.0/24', prefixLen: 24, size: '256' },
        { cidr: '10.1.5.0/24', prefixLen: 24, size: '256' },
      ],
    }),
    allocate: vi.fn().mockResolvedValue({ ok: true, data: { id: 77, cidr: '10.1.4.0/24' } }),
    split: vi.fn().mockResolvedValue({
      ok: true,
      data: { applied: false, children: ['10.1.0.0/24', '10.1.1.0/24'], conflicts: [] },
    }),
    remove: vi.fn().mockResolvedValue({ ok: true, data: { id: 2 } }),
    restore: vi
      .fn()
      .mockResolvedValue({ ok: true, data: { prefix: networkA, suggestedGateways: [] } }),
  } as never;
}
