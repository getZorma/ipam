'use server';

/**
 * Server Actions für die Zuweisungsdialoge (`AssignCustomerDialog`, `ReleaseAssignmentDialog`,
 * `AssignNetworkDialog`). Auch von den Prefix- und Netzseiten (AP-11/AP-12) verwendbar:
 * `import { assignCustomerAction } from '@/app/(staff)/customers/assignment-actions'`.
 */
import { z } from 'zod';
import {
  ASSIGNMENT_TARGET_TYPES,
  cidrStringSchema,
  idSchema,
  optionalText,
} from '@/server/contracts';
import { NotFoundError } from '@/server/errors';
import { authedAction } from '@/server/http';
import { mockPrefixes } from '@/server/mocks/fixtures';
import { withMockFallback } from '@/server/mocks/fallback';
import { assignmentService } from '@/server/services/assignment';
import { prefixService } from '@/server/services/prefix';

const target = { targetType: z.enum(ASSIGNMENT_TARGET_TYPES), id: idSchema };
const PERMISSIONS = ['assignment.prefix', 'assignment.address'] as const;

/** Weist ein Netz (samt Teilbaum) oder eine Einzel-IP einem Kunden zu. */
export const assignCustomerAction = authedAction(
  {
    permission: PERMISSIONS,
    audience: 'staff',
    input: z.strictObject({ ...target, customerId: idSchema, note: optionalText(500).optional() }),
  },
  async ({ actor }, { targetType, id, customerId, note }) => {
    const input = { customerId, note };
    if (targetType === 'prefix') {
      return withMockFallback(
        () => assignmentService.assignPrefix(actor, id, input),
        () => mockPrefixes[0]!,
      );
    }
    return assignmentService.assignAddress(actor, id, input);
  },
);

/** Beendet die Zuweisung. */
export const releaseCustomerAction = authedAction(
  {
    permission: PERMISSIONS,
    audience: 'staff',
    input: z.strictObject({ ...target, note: optionalText(500).optional() }),
  },
  async ({ actor }, { targetType, id, note }) => {
    if (targetType === 'prefix') {
      return withMockFallback(
        () => assignmentService.releasePrefix(actor, id, { note }),
        () => mockPrefixes[0]!,
      );
    }
    return assignmentService.releaseAddress(actor, id, { note });
  },
);

/** „Netz zuweisen“ von der Kundenseite: sucht das sichtbare Netz zur CIDR und weist es zu. */
export const assignNetworkByCidrAction = authedAction(
  {
    permission: 'assignment.prefix',
    audience: 'staff',
    input: z.strictObject({
      customerId: idSchema,
      cidr: cidrStringSchema,
      note: optionalText(500).optional(),
    }),
  },
  async ({ actor }, { customerId, cidr, note }) => {
    const found = await withMockFallback(
      () => prefixService.list(actor, { q: cidr, kind: 'network', limit: 20 }),
      () => ({
        items: mockPrefixes.filter((p) => p.cidr === cidr && p.kind === 'network'),
        nextCursor: null,
      }),
    );
    const network = found.items.find((item) => item.cidr === cidr);
    if (!network) throw new NotFoundError('prefix');
    return withMockFallback(
      () => assignmentService.assignPrefix(actor, network.id, { customerId, note }),
      () => network,
    );
  },
);
