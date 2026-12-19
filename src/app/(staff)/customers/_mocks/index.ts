/**
 * Mock-Daten für die Reiter der Kundenseite, solange Zuweisungen (AP-10), Benutzer (AP-06)
 * bzw. Audit (AP-03) nicht gemergt sind. Nur zusammen mit `withMockFallback` verwenden;
 * Welle 3 entfernt dieses Verzeichnis.
 */
import type { AssignmentStaffDto } from '@/server/contracts/assignments';
import type { AuditStaffDto } from '@/server/contracts/audit';
import type { UserStaffDto } from '@/server/contracts/users';

const customer = { id: 1, label: 'Kunde A GmbH' };
const operator = { id: 1, label: 'Admin' };

export const mockPrefixAssignments: AssignmentStaffDto[] = [
  {
    id: 1,
    targetType: 'prefix',
    family: 4,
    range: '10.1.1.0/24',
    prefixId: 4,
    addressId: null,
    assignedAt: '2026-11-02T09:00:00.000Z',
    releasedAt: null,
    customer,
    assignedBy: operator,
    releasedBy: null,
    note: null,
  },
  {
    id: 2,
    targetType: 'prefix',
    family: 6,
    range: '2001:db8:1::/64',
    prefixId: 9,
    addressId: null,
    assignedAt: '2026-11-05T09:00:00.000Z',
    releasedAt: null,
    customer,
    assignedBy: operator,
    releasedBy: null,
    note: null,
  },
];

export const mockAddressAssignments: AssignmentStaffDto[] = [
  {
    id: 3,
    targetType: 'address',
    family: 4,
    range: '10.1.3.10',
    prefixId: null,
    addressId: 110,
    assignedAt: '2026-11-10T09:00:00.000Z',
    releasedAt: null,
    customer,
    assignedBy: operator,
    releasedBy: null,
    note: null,
  },
];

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

export const mockCustomerHistory: AuditStaffDto[] = [
  {
    id: 1,
    ts: '2026-12-01T08:00:00.000Z',
    actorLabel: 'Admin',
    actorIsOperator: true,
    action: 'customer.create',
    entityType: 'customer',
    entityId: 1,
    entityLabel: 'K10001 – Kunde A GmbH',
    diff: null,
    actorUserId: 1,
    actorType: 'user',
    authMethod: 'password',
    ip: null,
    requestId: null,
    customerId: 1,
    siteId: null,
    reason: null,
  },
];
