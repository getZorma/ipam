/** Vertrag Stammdaten: Standorte und VLANs (AP-04). Keine VRFs (Gesamtplan §5). */
import { z } from 'zod';
import type { Actor } from '../authz/types';
import {
  type Id,
  type Page,
  auditStampSchema,
  idSchema,
  isoDateTimeSchema,
  optionalText,
  pageQuerySchema,
} from './common';

// --- Standorte --------------------------------------------------------------------------

export const siteCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9_-]{0,15}$/, { message: 'invalid_site_code' });

export const siteDtoSchema = z.object({
  id: idSchema,
  code: z.string(),
  name: z.string(),
  street: z.string().nullable(),
  zip: z.string().nullable(),
  city: z.string().nullable(),
  /** ISO 3166-1 alpha-2. */
  country: z.string().nullable(),
  description: z.string().nullable(),
  deletedAt: isoDateTimeSchema.nullable(),
  ...auditStampSchema.shape,
});
/** Nur für Betreiber. Kunden sehen Standorte nie als eigenes Objekt, nur {@link siteRefSchema}. */
export type SiteDto = z.infer<typeof siteDtoSchema>;

/** Was Kunden von einem Standort sehen: der Name an ihren eigenen Netzen (A §2.2, Fußnote 1). */
export const siteRefSchema = z.object({ id: idSchema, code: z.string(), name: z.string() });
export type SiteRef = z.infer<typeof siteRefSchema>;

export const createSiteInputSchema = z.strictObject({
  code: siteCodeSchema,
  name: z.string().trim().min(1).max(100),
  street: optionalText(200).optional(),
  zip: optionalText(16).optional(),
  city: optionalText(100).optional(),
  country: z
    .preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
      z.string().trim().toUpperCase().length(2).nullable(),
    )
    .optional(),
  description: optionalText(500).optional(),
});
export type CreateSiteInput = z.infer<typeof createSiteInputSchema>;

export const updateSiteInputSchema = createSiteInputSchema.partial();
export type UpdateSiteInput = z.infer<typeof updateSiteInputSchema>;

export const siteListQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().max(100).optional(),
  includeDeleted: z.coerce.boolean().optional(),
});
export type SiteListQuery = z.infer<typeof siteListQuerySchema>;

export interface SiteService {
  list(actor: Actor, query: SiteListQuery): Promise<Page<SiteDto>>;
  /** Alle sichtbaren Standorte ohne Paginierung (Auswahllisten). */
  listAll(actor: Actor): Promise<SiteRef[]>;
  get(actor: Actor, id: Id): Promise<SiteDto>;
  create(actor: Actor, input: CreateSiteInput): Promise<SiteDto>;
  update(actor: Actor, id: Id, input: UpdateSiteInput): Promise<SiteDto>;
  /** Soft-Delete; abgelehnt, solange Prefixe, VLANs oder VPN-Tunnel am Standort hängen. */
  remove(actor: Actor, id: Id): Promise<void>;
  restore(actor: Actor, id: Id): Promise<SiteDto>;
}

// --- VLANs ------------------------------------------------------------------------------

export const vlanVidSchema = z.coerce.number().int().min(1).max(4094);

export const vlanDtoSchema = z.object({
  id: idSchema,
  site: siteRefSchema,
  vid: z.number().int(),
  name: z.string(),
  description: z.string().nullable(),
  /** Anzahl der Netze, die dieses VLAN verwenden. */
  networkCount: z.number().int().optional(),
  deletedAt: isoDateTimeSchema.nullable(),
  ...auditStampSchema.shape,
});
export type VlanDto = z.infer<typeof vlanDtoSchema>;

/** VLAN-Angabe an einem Netz (auch für Kunden sichtbar: nur ID und Name). */
export const vlanRefSchema = z.object({ id: idSchema, vid: z.number().int(), name: z.string() });
export type VlanRef = z.infer<typeof vlanRefSchema>;

export const createVlanInputSchema = z.strictObject({
  siteId: idSchema,
  vid: vlanVidSchema,
  name: z.string().trim().min(1).max(100),
  description: optionalText(500).optional(),
});
export type CreateVlanInput = z.infer<typeof createVlanInputSchema>;

/** Der Standort eines VLANs ist nicht änderbar. */
export const updateVlanInputSchema = createVlanInputSchema.omit({ siteId: true }).partial();
export type UpdateVlanInput = z.infer<typeof updateVlanInputSchema>;

export const vlanListQuerySchema = pageQuerySchema.extend({
  siteId: idSchema.optional(),
  q: z.string().trim().max(100).optional(),
  includeDeleted: z.coerce.boolean().optional(),
});
export type VlanListQuery = z.infer<typeof vlanListQuerySchema>;

export interface VlanService {
  list(actor: Actor, query: VlanListQuery): Promise<Page<VlanDto>>;
  /** VLANs eines Standorts ohne Paginierung (Auswahl in „Netz bearbeiten“). */
  listForSite(actor: Actor, siteId: Id): Promise<VlanRef[]>;
  get(actor: Actor, id: Id): Promise<VlanDto>;
  create(actor: Actor, input: CreateVlanInput): Promise<VlanDto>;
  update(actor: Actor, id: Id, input: UpdateVlanInput): Promise<VlanDto>;
  /** Soft-Delete; abgelehnt, solange ein Netz das VLAN verwendet. */
  remove(actor: Actor, id: Id): Promise<void>;
  restore(actor: Actor, id: Id): Promise<VlanDto>;
}
