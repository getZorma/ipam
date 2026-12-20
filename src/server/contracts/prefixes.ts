/**
 * Vertrag Prefix-Hierarchie (AP-07): Container und Netze, IPv4 und IPv6.
 *
 * Netze (kind = 'network') werden ausschließlich über `networkService.createNetwork()`
 * angelegt und über `editNetwork()` geändert (networks.ts). Dieser Vertrag enthält bewusst
 * keine generische „Prefix ändern“-Funktion für Netze (A §2.3, Ebene 1).
 */
import { z } from 'zod';
import type { Actor, DtoFor } from '../authz/types';
import {
  type Id,
  type Page,
  auditStampSchema,
  bigCountSchema,
  cidrStringSchema,
  idSchema,
  ipAddressStringSchema,
  ipFamilyQuerySchema,
  ipFamilySchema,
  isoDateTimeSchema,
  optionalText,
  pageQuerySchema,
  refSchema,
  versionSchema,
} from './common';
import { PREFIX_KINDS, PREFIX_ROLES, PREFIX_STATUSES } from './enums';
import type { CreateNetworkInput, NetworkStaffDto } from './networks';
import { siteRefSchema } from './sites';

// --- Auslastung (A §3.4) ----------------------------------------------------------------

export const usageDtoSchema = z.object({
  /**
   * `addresses`: belegte / nutzbare Adressen (IPv4-Netz);
   * `count`: nur Anzahl belegter Adressen (IPv6-Netz, Prozentwert bedeutungslos);
   * `children`: Summe der Größen direkter Kinder / eigene Größe (Container; IPv6 in /64-Einheiten).
   */
  unit: z.enum(['addresses', 'count', 'children']),
  used: bigCountSchema,
  /** `null` bei `unit = 'count'`. */
  total: bigCountSchema.nullable(),
  /** 0–100, eine Nachkommastelle; `null`, wenn nicht sinnvoll. */
  percent: z.number().nullable(),
});
export type UsageDto = z.infer<typeof usageDtoSchema>;

// --- DTOs -------------------------------------------------------------------------------

export const prefixCustomerDtoSchema = z.object({
  id: idSchema,
  family: ipFamilySchema,
  cidr: z.string(),
  prefixLen: z.number().int(),
  kind: z.enum(PREFIX_KINDS),
  name: z.string().nullable(),
  description: z.string().nullable(),
  status: z.enum(PREFIX_STATUSES),
  /** Sichtbarer Elternprefix; `null`, wenn es keinen gibt oder er nicht sichtbar ist. */
  parentId: idSchema.nullable(),
  /** Kunden sehen nur den Standortnamen. */
  site: siteRefSchema.nullable(),
  /** Nur gefüllt, wenn die Abfrage es verlangt (`withUsage`). */
  usage: usageDtoSchema.optional(),
});
export type PrefixCustomerDto = z.infer<typeof prefixCustomerDtoSchema>;

export const prefixStaffDtoSchema = prefixCustomerDtoSchema.extend({
  role: z.enum(PREFIX_ROLES),
  /** Direkte Zuweisung. */
  customer: refSchema.nullable(),
  /** Geerbt vom nächsten zugewiesenen Vorfahren oder sich selbst. */
  effectiveCustomer: refSchema.nullable(),
  internalNote: z.string().nullable(),
  childCount: z.number().int().optional(),
  version: versionSchema,
  deletedAt: isoDateTimeSchema.nullable(),
  ...auditStampSchema.shape,
});
export type PrefixStaffDto = z.infer<typeof prefixStaffDtoSchema>;

export type PrefixDtoFor<A extends Actor> = DtoFor<A, PrefixStaffDto, PrefixCustomerDto>;

// --- Eingaben ---------------------------------------------------------------------------

export const createContainerInputSchema = z.strictObject({
  cidr: cidrStringSchema,
  name: optionalText(100).optional(),
  description: optionalText(500).optional(),
  /** `null` = standortübergreifend. Hat der Elternprefix einen Standort, wird er zwingend geerbt. */
  siteId: idSchema.nullable().optional(),
  status: z.enum(PREFIX_STATUSES).default('active'),
  internalNote: optionalText(10_000).optional(),
});
export type CreateContainerInput = z.infer<typeof createContainerInputSchema>;

/** PATCH nur für Container-Metadaten (A §3.7). */
export const updateContainerInputSchema = createContainerInputSchema
  .omit({ cidr: true })
  .partial()
  // ohne Default: ein PATCH ohne `status` darf den Status nicht auf `active` zurücksetzen
  .extend({ status: z.enum(PREFIX_STATUSES).optional(), version: versionSchema });
export type UpdateContainerInput = z.infer<typeof updateContainerInputSchema>;

export const prefixListQuerySchema = pageQuerySchema.extend({
  family: ipFamilyQuerySchema.optional(),
  siteId: idSchema.optional(),
  /** `root` = oberste Ebene. */
  parentId: z.union([z.literal('root'), idSchema]).optional(),
  kind: z.enum(PREFIX_KINDS).optional(),
  role: z.enum(PREFIX_ROLES).optional(),
  status: z.enum(PREFIX_STATUSES).optional(),
  customerId: idSchema.optional(),
  /** Text in Name, Beschreibung, CIDR. */
  q: z.string().trim().max(100).optional(),
  /** Prefixe, die diese Adresse enthalten. */
  contains: ipAddressStringSchema.optional(),
  /** Prefixe innerhalb dieses Blocks. */
  within: cidrStringSchema.optional(),
  // Services erhalten einen echten Boolean; die Route liest die Query mit z.stringbool() (prefixListRouteQuerySchema).
  withUsage: z.coerce.boolean().optional(),
});
export type PrefixListQuery = z.infer<typeof prefixListQuerySchema>;

export const FREE_BLOCK_STRATEGIES = ['first_fit', 'best_fit'] as const;

export const nextFreeQuerySchema = z.object({
  prefixLen: z.coerce.number().int().min(0).max(128),
  count: z.coerce.number().int().min(1).max(64).default(1),
  strategy: z.enum(FREE_BLOCK_STRATEGIES).default('first_fit'),
});
export type NextFreeQuery = z.infer<typeof nextFreeQuerySchema>;

export const freeBlockDtoSchema = z.object({
  cidr: z.string(),
  prefixLen: z.number().int(),
  size: bigCountSchema,
});
export type FreeBlockDto = z.infer<typeof freeBlockDtoSchema>;

/** Obergrenze je Aufteilung (A §3.3). */
export const SPLIT_MAX_CHILDREN = 1024;

export const splitPrefixInputSchema = z.strictObject({
  prefixLen: z.number().int().min(1).max(128),
  dryRun: z.boolean().default(false),
  version: versionSchema,
});
export type SplitPrefixInput = z.infer<typeof splitPrefixInputSchema>;

export const splitResultDtoSchema = z.object({
  /** `false` bei `dryRun` oder wenn Konflikte den Vorgang verhindern. */
  applied: z.boolean(),
  children: z.array(z.string()),
  /** Adressen, die zur Netz-/Broadcastadresse eines Kindes würden. */
  conflicts: z.array(
    z.object({ address: z.string(), child: z.string(), reason: z.enum(['network', 'broadcast']) }),
  ),
});
export type SplitResultDto = z.infer<typeof splitResultDtoSchema>;

export const deletePrefixInputSchema = z.strictObject({ version: versionSchema });
export type DeletePrefixInput = z.infer<typeof deletePrefixInputSchema>;

/** Ergebnis von „Wiederherstellen“: Gateways aus dem Audit-Snapshot als Vorschlag (A §1.3). */
export const restoreResultDtoSchema = z.object({
  prefix: prefixStaffDtoSchema,
  /** Vorschlag für „Netz bearbeiten“; leer bei Containern. */
  suggestedGateways: z.array(z.record(z.string(), z.unknown())),
});
export type RestoreResultDto = z.infer<typeof restoreResultDtoSchema>;

// --- Service ----------------------------------------------------------------------------

/** `allocate`: Netz der gewünschten Länge im Container suchen und über `createNetwork()` anlegen. */
export interface AllocateNetworkInput {
  prefixLen: number;
  strategy?: (typeof FREE_BLOCK_STRATEGIES)[number];
  /** Netzdaten ohne `cidr` – das CIDR bestimmt die Suche unter Adressraum-Sperre. */
  network: Omit<CreateNetworkInput, 'cidr'>;
}

export interface PrefixService {
  list<A extends Actor>(actor: A, query: PrefixListQuery): Promise<Page<PrefixDtoFor<A>>>;
  get<A extends Actor>(actor: A, id: Id): Promise<PrefixDtoFor<A>>;
  /** Direkte Kinder, sortiert nach Startadresse; `parentId = null` liefert die oberste Ebene. */
  children<A extends Actor>(
    actor: A,
    parentId: Id | null,
    options?: { family?: 4 | 6; withUsage?: boolean },
  ): Promise<PrefixDtoFor<A>[]>;
  /** Sichtbare Vorfahren von der Wurzel bis zum Elternprefix (Brotkrumen). */
  ancestors<A extends Actor>(actor: A, id: Id): Promise<PrefixDtoFor<A>[]>;

  createContainer(actor: Actor, input: CreateContainerInput): Promise<PrefixStaffDto>;
  updateContainer(actor: Actor, id: Id, input: UpdateContainerInput): Promise<PrefixStaffDto>;
  /**
   * Soft-Delete. Container: Kinder rücken zum Großelternteil auf. Netz: nur ohne Adressen
   * (außer Gateways) und ohne Kundenzuweisung; Einstellungen/Gateways als Snapshot ins Audit.
   */
  remove(actor: Actor, id: Id, input: DeletePrefixInput): Promise<void>;
  /** Prüft Überlappung neu. */
  restore(actor: Actor, id: Id): Promise<RestoreResultDto>;
  /** Papierkorb: soft-gelöschte Prefixe. */
  listTrash(actor: Actor, query: PrefixListQuery): Promise<Page<PrefixStaffDto>>;

  /** Freie Blöcke eines Containers (Belegungsansicht). */
  freeBlocks(actor: Actor, id: Id): Promise<FreeBlockDto[]>;
  /** Vorschau ohne Sperre (A §3.1). */
  nextFree(actor: Actor, id: Id, query: NextFreeQuery): Promise<FreeBlockDto[]>;
  /** Wiederholt die Suche unter Adressraum-Sperre und legt das Netz an (Rechte #5–#7, #15). */
  allocate(actor: Actor, containerId: Id, input: AllocateNetworkInput): Promise<NetworkStaffDto>;
  /** A §3.3; Kunden dürfen nicht aufteilen (Nutzerentscheidung 5). */
  split(actor: Actor, id: Id, input: SplitPrefixInput): Promise<SplitResultDto>;
  usage(actor: Actor, id: Id): Promise<UsageDto>;
}
