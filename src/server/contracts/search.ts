/** Vertrag Suche und Statistik (AP-15). */
import { z } from 'zod';
import type { Actor } from '../authz/types';
import { type Id, bigCountSchema, idSchema, ipFamilySchema } from './common';
import { type UsageDto, usageDtoSchema } from './prefixes';

// --- Suche (A §3.5) ---------------------------------------------------------------------

export const SEARCH_HIT_TYPES = [
  'address',
  'network',
  'container',
  'customer',
  'site',
  'vlan',
  'user',
] as const;

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type SearchQuery = z.infer<typeof searchQuerySchema>;

export const searchHitSchema = z.object({
  type: z.enum(SEARCH_HIT_TYPES),
  id: idSchema,
  /** Haupttext, z. B. `10.1.2.3` oder `10.1.0.0/24`. */
  label: z.string(),
  /** Zusatz, z. B. Hostname, Netzname, Kundenname. */
  sublabel: z.string().nullable(),
  /** Zielpfad in der Oberfläche der Zielgruppe (Staff: `/networks/12`, Portal: `/portal/networks/12`). */
  href: z.string(),
  /** Feld, das getroffen hat (`address`, `hostname`, `mac`, `name`, `description`, `cidr` …). */
  matchedField: z.string(),
});
export type SearchHit = z.infer<typeof searchHitSchema>;

export const searchResultDtoSchema = z.object({
  query: z.string(),
  /** Wie die Eingabe klassifiziert wurde. */
  classification: z.enum(['address', 'prefix', 'number', 'mac', 'text']),
  hits: z.array(searchHitSchema),
  /** Es gibt mehr Treffer als `limit`. */
  truncated: z.boolean(),
});
export type SearchResultDto = z.infer<typeof searchResultDtoSchema>;

export interface SearchService {
  /** Alle Treffer laufen durch den Sichtbarkeitsfilter des Akteurs. */
  search(actor: Actor, query: SearchQuery): Promise<SearchResultDto>;
}

// --- Statistik (A §3.4) -----------------------------------------------------------------

export const familyStatsSchema = z.object({
  family: ipFamilySchema,
  containerCount: z.number().int(),
  networkCount: z.number().int(),
  addressCount: bigCountSchema,
  /** Aggregiert über Netze; bei IPv6 `unit = 'count'`. */
  usage: usageDtoSchema,
});
export type FamilyStats = z.infer<typeof familyStatsSchema>;

export const statsOverviewDtoSchema = z.object({
  families: z.array(familyStatsSchema),
  siteCount: z.number().int().nullable(),
  customerCount: z.number().int().nullable(),
  /** Am stärksten ausgelastete IPv4-Netze. */
  topNetworks: z.array(
    z.object({
      id: idSchema,
      cidr: z.string(),
      name: z.string().nullable(),
      usage: usageDtoSchema,
    }),
  ),
  generatedAt: z.string(),
});
export type StatsOverviewDto = z.infer<typeof statsOverviewDtoSchema>;

export const scopedStatsDtoSchema = z.object({
  id: idSchema,
  label: z.string(),
  families: z.array(familyStatsSchema),
  generatedAt: z.string(),
});
export type ScopedStatsDto = z.infer<typeof scopedStatsDtoSchema>;

export interface StatsService {
  /** Dashboard; Werte nach Sichtbarkeit des Akteurs (Cache-Schlüssel enthält den Scope). */
  overview(actor: Actor): Promise<StatsOverviewDto>;
  site(actor: Actor, siteId: Id): Promise<ScopedStatsDto>;
  customer(actor: Actor, customerId: Id): Promise<ScopedStatsDto>;
  /** Auslastung mehrerer Netze in einer gruppierten Abfrage (Listenansichten). */
  networkUsage(actor: Actor, networkIds: readonly Id[]): Promise<Record<Id, UsageDto>>;
}
