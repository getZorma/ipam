/**
 * Eingabeschemata des Prefix-Service, die im Vertrag (`contracts/prefixes.ts`) fehlen: der Body
 * von `allocate`, die Query-Schemata der Routen und die Body-Varianten mit optionaler `version`
 * (Header `If-Match`). Siehe Änderungswünsche im Abschlussbericht AP-07.
 */
import { z } from 'zod';
import { ipFamilyQuerySchema, versionSchema } from '../../contracts/common';
import { createNetworkInputSchema } from '../../contracts/networks';
import {
  FREE_BLOCK_STRATEGIES,
  deletePrefixInputSchema,
  prefixListQuerySchema,
  splitPrefixInputSchema,
  updateContainerInputSchema,
} from '../../contracts/prefixes';

/** Body von `POST /prefixes/{id}/allocate` (im Vertrag nur als TS-Interface vorhanden). */
export const allocateNetworkInputSchema = z.strictObject({
  prefixLen: z.number().int().min(0).max(128),
  strategy: z.enum(FREE_BLOCK_STRATEGIES).default('first_fit'),
  /** Netzdaten ohne `cidr` – das CIDR bestimmt die Suche unter Adressraum-Sperre. */
  network: createNetworkInputSchema.omit({ cidr: true }),
});

// Route Handler: `version` darf statt im Body auch im Header `If-Match` stehen (§0.4).
const optionalVersion = { version: versionSchema.optional() };
export const containerPatchBodySchema = updateContainerInputSchema.extend(optionalVersion);
export const deletePrefixBodySchema = deletePrefixInputSchema.extend(optionalVersion);
export const splitPrefixBodySchema = splitPrefixInputSchema.extend(optionalVersion);

/**
 * Boolesche Query-Parameter: `z.coerce.boolean()` aus dem Vertrag wertet jede nicht-leere
 * Zeichenkette – auch `"false"` – als `true`. Die Routen verwenden deshalb `z.stringbool()`.
 */
const queryBoolean = z.stringbool().optional();

/** Query von `GET /prefixes` (Vertragsschema mit korrigiertem `withUsage`). */
export const prefixListRouteQuerySchema = prefixListQuerySchema.extend({
  withUsage: queryBoolean,
});

/** Query von `GET /prefixes/{id}/children`. */
export const childrenQuerySchema = z.object({
  family: ipFamilyQuerySchema.optional(),
  withUsage: queryBoolean,
});
