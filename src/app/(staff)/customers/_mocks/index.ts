/**
 * Mock-Daten für den Reiter „Benutzer“, solange AP-06 nicht gemergt ist. Nur zusammen mit `withMockFallback` verwenden;
 * Welle 3 entfernt dieses Verzeichnis.
 */
import type { UserStaffDto } from '@/server/contracts/users';

export const mockCustomerUsers: UserStaffDto[] = [
  {
    id: 11,
    email: 'admin@kunde-a.test',
    displayName: 'Anna Admin',
    status: 'active',
    lastLoginAt: '2026-12-18T07:30:00.000Z',
    roles: [
      {
        role: 'customer_admin',
        scope: { type: 'customer', customerId: 1 },
        scopeLabel: 'Kunde A GmbH',
        source: 'manual',
      },
    ],
    hasTotp: false,
    type: 'customer',
    customer: { id: 1, label: 'Kunde A GmbH' },
    username: null,
    locale: 'de',
    hasPassword: true,
    mustChangePassword: false,
    entraLinkPending: false,
    identities: [],
    deletedAt: null,
    createdAt: '2026-11-01T08:00:00.000Z',
    createdBy: 1,
    updatedAt: '2026-11-01T08:00:00.000Z',
    updatedBy: 1,
  },
];
