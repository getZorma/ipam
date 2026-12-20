/**
 * Gemeinsame Typen der Prefix-Oberfläche (AP-11). Die Komponenten kennen keine Services:
 * Daten und Server Actions kommen als Props von den Seiten (`src/app/(staff)/prefixes`).
 */
import type { ActionResult } from '@/server/contracts/problem';
import type {
  FreeBlockDto,
  PrefixStaffDto,
  RestoreResultDto,
  SplitResultDto,
} from '@/server/contracts/prefixes';
import type { SiteRef } from '@/server/contracts/sites';
import type { PrefixWarnings } from '@/server/contracts/vpn';

/** Was der Akteur darf – nur Bedienführung, die Services prüfen erneut. */
export interface PrefixCapabilities {
  /** `prefix.write`: Container anlegen, löschen, aufteilen, wiederherstellen. */
  canWrite: boolean;
  /** `prefix.allocate`: Netz aus Container zuteilen. */
  canAllocate: boolean;
  /** `prefix.next_free`: Vorschau suchen. */
  canNextFree: boolean;
  /** `network.edit`/`prefix.write`: Link „Netz anlegen“ (AP-12). */
  canCreateNetwork: boolean;
}

export interface LoadChildrenInput {
  parentId: number | null;
  family?: 4 | 6;
  siteId?: number;
}

export interface CreateContainerFormInput {
  cidr: string;
  name?: string | null;
  description?: string | null;
  siteId?: number | null;
  status: 'active' | 'reserved' | 'deprecated';
  internalNote?: string | null;
}

export interface NextFreeActionInput {
  containerId: number;
  prefixLen: number;
  count: number;
  strategy: 'first_fit' | 'best_fit';
}

export interface AllocateActionInput {
  containerId: number;
  prefixLen: number;
  strategy: 'first_fit' | 'best_fit';
  name?: string | null;
  description?: string | null;
  siteId?: number | null;
}

export interface SplitActionInput {
  id: number;
  prefixLen: number;
  dryRun: boolean;
  version: number;
}

export interface PrefixActions {
  loadChildren: (input: LoadChildrenInput) => Promise<ActionResult<PrefixStaffDto[]>>;
  /** `warnings`: nicht blockierende Hinweise (offene VPN-Überschneidungen des neuen Containers). */
  createContainer: (
    input: CreateContainerFormInput,
  ) => Promise<ActionResult<PrefixStaffDto & { warnings?: PrefixWarnings }>>;
  nextFree: (input: NextFreeActionInput) => Promise<ActionResult<FreeBlockDto[]>>;
  allocate: (
    input: AllocateActionInput,
  ) => Promise<ActionResult<{ id: number; cidr: string; vpnConflicts?: number }>>;
  split: (input: SplitActionInput) => Promise<ActionResult<SplitResultDto>>;
  remove: (input: { id: number; version: number }) => Promise<ActionResult<{ id: number }>>;
  restore: (input: { id: number }) => Promise<ActionResult<RestoreResultDto>>;
}

export type { SiteRef };
