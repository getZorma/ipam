/**
 * Stammdaten in DTO-Form für Komponententests (Standorte, Kunden). Netze und Adressen liegen
 * bei den Komponenten: `src/components/ipam/address/test-fixtures.ts`.
 */
import type { CustomerStaffDto } from '@/server/contracts/customers';
import type { SiteDto } from '@/server/contracts/sites';

const stamp = {
  createdAt: '2026-12-01T08:00:00.000Z',
  createdBy: 1,
  updatedAt: '2026-12-10T09:30:00.000Z',
  updatedBy: 1,
};

export const mockSites: SiteDto[] = [
  {
    id: 1,
    code: 'FRA1',
    name: 'Frankfurt 1',
    street: 'Hanauer Landstraße 1',
    zip: '60314',
    city: 'Frankfurt am Main',
    country: 'DE',
    description: null,
    deletedAt: null,
    ...stamp,
  },
  {
    id: 2,
    code: 'BER1',
    name: 'Berlin 1',
    street: null,
    zip: null,
    city: 'Berlin',
    country: 'DE',
    description: 'Zweitstandort',
    deletedAt: null,
    ...stamp,
  },
];

export const mockCustomers: CustomerStaffDto[] = [
  {
    id: 1,
    customerNo: 'K10001',
    name: 'Kunde A GmbH',
    status: 'active',
    contactEmail: 'it@kunde-a.test',
    require2fa: false,
    internalNote: 'Vertrag 4711',
    prefixCount: 2,
    addressCount: 1,
    userCount: 3,
    deletedAt: null,
    ...stamp,
  },
  {
    id: 2,
    customerNo: 'K10002',
    name: 'Kunde B AG',
    status: 'active',
    contactEmail: null,
    require2fa: true,
    internalNote: null,
    prefixCount: 1,
    addressCount: 1,
    userCount: 1,
    deletedAt: null,
    ...stamp,
  },
];
