'use server';

import { z } from 'zod';
import { idSchema } from '@/server/contracts/common';
import { createNetworkInputSchema } from '@/server/contracts/networks';
import type { MockMarker } from '@/components/ipam/prefix/types';
import {
  type PrefixStaffDto,
  type RestoreResultDto,
  createContainerInputSchema,
  nextFreeQuerySchema,
  splitPrefixInputSchema,
} from '@/server/contracts/prefixes';
import { authedAction } from '@/server/http';
import { withMockFallback } from '@/server/mocks/fallback';
import { prefixService } from '@/server/services';
import { loadChildren } from './_lib/data';
import { mockNextFree, mockPrefixes } from './_mocks';

/*
 * Server Actions der Prefix-Oberfläche (AP-11). Dünn: Eingabe prüfen, Service aufrufen.
 * Rechte, Sichtbarkeit und Audit liegen im Service; `permission` ist nur die Grobprüfung.
 * Ohne Service (NotImplementedError) liefern schreibende Actions mit IPAM_UI_MOCKS=1 `{ mock: true }`.
 */

const family = z.union([z.literal(4), z.literal(6)]);

export const loadChildrenAction = authedAction(
  {
    audience: 'staff',
    permission: 'prefix.read',
    input: z.strictObject({
      parentId: idSchema.nullable(),
      family: family.optional(),
      siteId: idSchema.optional(),
    }),
  },
  async ({ actor }, input) => {
    if (actor.type !== 'staff') throw new Error('staff only');
    return loadChildren(actor, input.parentId, { family: input.family, siteId: input.siteId });
  },
);

export const createContainerAction = authedAction(
  { audience: 'staff', permission: 'prefix.write', input: createContainerInputSchema },
  async ({ actor }, input) =>
    withMockFallback<PrefixStaffDto | MockMarker>(
      () => prefixService.createContainer(actor, input),
      () => ({ mock: true as const }),
    ),
);

export const nextFreeAction = authedAction(
  {
    audience: 'staff',
    permission: ['prefix.next_free', 'prefix.allocate'],
    input: z.object({ containerId: idSchema }).extend(nextFreeQuerySchema.shape),
  },
  async ({ actor }, { containerId, ...query }) =>
    withMockFallback(
      () => prefixService.nextFree(actor, containerId, query),
      () => {
        const container = mockPrefixes.find((p) => p.id === containerId);
        return mockNextFree(container?.cidr ?? '10.0.0.0/16', query.prefixLen, query.count);
      },
    ),
);

export const allocateAction = authedAction(
  {
    audience: 'staff',
    permission: 'prefix.allocate',
    input: z.strictObject({
      containerId: idSchema,
      prefixLen: z.number().int().min(1).max(128),
      strategy: z.enum(['first_fit', 'best_fit']),
      name: z.string().trim().max(100).nullable().optional(),
      description: z.string().trim().max(500).nullable().optional(),
      siteId: idSchema.nullable().optional(),
    }),
  },
  async ({ actor }, input) => {
    // Netz ohne Gateways und DHCP: Einstellungen folgen über „Netz bearbeiten“ (AP-12).
    const network = createNetworkInputSchema.omit({ cidr: true }).parse({
      name: input.name || null,
      description: input.description || null,
      siteId: input.siteId ?? null,
      settings: {},
    });
    return withMockFallback<{ id: number; cidr: string } | MockMarker>(
      async () => {
        const created = await prefixService.allocate(actor, input.containerId, {
          prefixLen: input.prefixLen,
          strategy: input.strategy,
          network,
        });
        return { id: created.prefix.id, cidr: created.prefix.cidr };
      },
      () => ({ mock: true as const }),
    );
  },
);

export const splitAction = authedAction(
  {
    audience: 'staff',
    permission: 'prefix.write',
    input: z.object({ id: idSchema }).extend(splitPrefixInputSchema.shape),
  },
  async ({ actor }, { id, ...input }) =>
    withMockFallback(
      () => prefixService.split(actor, id, input),
      () => {
        const parent = mockPrefixes.find((p) => p.id === id);
        const base = parent ? parent.prefixLen : 16;
        const count = Math.min(2 ** (input.prefixLen - base), 1024);
        const root = (parent?.cidr ?? '10.1.0.0/16').split('/')[0]!.split('.');
        const children = Array.from({ length: Math.min(count, 64) }, (_, i) =>
          parent?.family === 6
            ? `2001:db8:${i}::/${input.prefixLen}`
            : `${root[0]}.${root[1]}.${((i * 2 ** (32 - input.prefixLen)) >> 8) & 255}.0/${input.prefixLen}`,
        );
        return { applied: !input.dryRun, children, conflicts: [] };
      },
    ),
);

export const removeAction = authedAction(
  {
    audience: 'staff',
    permission: 'prefix.write',
    input: z.strictObject({ id: idSchema, version: z.number().int().positive() }),
  },
  async ({ actor }, { id, version }) =>
    withMockFallback<{ id: number } | MockMarker>(
      async () => {
        await prefixService.remove(actor, id, { version });
        return { id };
      },
      () => ({ mock: true as const }),
    ),
);

export const restoreAction = authedAction(
  { audience: 'staff', permission: 'prefix.write', input: z.strictObject({ id: idSchema }) },
  async ({ actor }, { id }) =>
    withMockFallback<RestoreResultDto | MockMarker>(
      () => prefixService.restore(actor, id),
      () => ({ mock: true as const }),
    ),
);
