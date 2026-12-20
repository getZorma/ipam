'use server';

import { z } from 'zod';
import { idSchema } from '@/server/contracts/common';
import { createNetworkInputSchema } from '@/server/contracts/networks';
import {
  createContainerInputSchema,
  nextFreeQuerySchema,
  splitPrefixInputSchema,
} from '@/server/contracts/prefixes';
import { authedAction } from '@/server/http';
import { prefixService } from '@/server/services';
import { vpnConflictsForPrefix, withVpnWarnings } from '@/server/services/vpn/prefix-warnings';
import { loadChildren } from './_lib/data';

/*
 * Server Actions der Prefix-Oberfläche (AP-11). Dünn: Eingabe prüfen, Service aufrufen.
 * Rechte, Sichtbarkeit und Audit liegen im Service; `permission` ist nur die Grobprüfung.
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
  async ({ actor }, input) => {
    const prefix = await prefixService.createContainer(actor, input);
    // Überschneidung mit einem per VPN verbundenen Standort: Hinweis, kein Fehler.
    return withVpnWarnings(actor, prefix, prefix);
  },
);

export const nextFreeAction = authedAction(
  {
    audience: 'staff',
    permission: ['prefix.next_free', 'prefix.allocate'],
    input: z.object({ containerId: idSchema }).extend(nextFreeQuerySchema.shape),
  },
  async ({ actor }, { containerId, ...query }) => prefixService.nextFree(actor, containerId, query),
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
    const created = await prefixService.allocate(actor, input.containerId, {
      prefixLen: input.prefixLen,
      strategy: input.strategy,
      network,
    });
    return {
      id: created.prefix.id,
      cidr: created.prefix.cidr,
      vpnConflicts: (await vpnConflictsForPrefix(actor, created.prefix)).length,
    };
  },
);

export const splitAction = authedAction(
  {
    audience: 'staff',
    permission: 'prefix.write',
    input: z.object({ id: idSchema }).extend(splitPrefixInputSchema.shape),
  },
  async ({ actor }, { id, ...input }) => prefixService.split(actor, id, input),
);

export const removeAction = authedAction(
  {
    audience: 'staff',
    permission: 'prefix.write',
    input: z.strictObject({ id: idSchema, version: z.number().int().positive() }),
  },
  async ({ actor }, { id, version }) => {
    await prefixService.remove(actor, id, { version });
    return { id };
  },
);

export const restoreAction = authedAction(
  { audience: 'staff', permission: 'prefix.write', input: z.strictObject({ id: idSchema }) },
  async ({ actor }, { id }) => prefixService.restore(actor, id),
);
