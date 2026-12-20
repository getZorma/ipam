/**
 * Hilfen für Verlaufs- und Audit-Ansichten (AP-03). Frei von Server- und React-Abhängigkeiten.
 */
import type { AuditCustomerDto, AuditEntityType, AuditStaffDto } from '@/server/contracts/audit';

/** Eintrag einer Verlaufsliste – Staff- oder Kunden-DTO. */
export type HistoryEntry = AuditStaffDto | AuditCustomerDto;

export const isStaffEntry = (entry: HistoryEntry): entry is AuditStaffDto => 'actorType' in entry;

export interface DiffRow {
  field: string;
  before: unknown;
  after: unknown;
}

/**
 * Zerlegt eine Audit-Differenz in Tabellenzeilen:
 * - `{ feld: [alt, neu] }` → eine Zeile je Feld;
 * - `{ created: {…} }` bzw. `{ snapshot: {…} }` → `kind` gesetzt, eine Zeile je Feld des Zustands.
 */
export function diffRows(diff: Record<string, unknown> | null | undefined): {
  kind: 'changes' | 'created' | 'snapshot';
  rows: DiffRow[];
} {
  if (!diff) return { kind: 'changes', rows: [] };
  const keys = Object.keys(diff);
  for (const kind of ['created', 'snapshot'] as const) {
    const value = diff[kind];
    if (keys.length === 1 && value !== null && typeof value === 'object' && !Array.isArray(value)) {
      return {
        kind,
        rows: Object.entries(value as Record<string, unknown>).map(([field, v]) => ({
          field,
          before: kind === 'snapshot' ? v : null,
          after: kind === 'created' ? v : null,
        })),
      };
    }
  }
  return {
    kind: 'changes',
    rows: keys.map((field) => {
      const value = diff[field];
      if (Array.isArray(value) && value.length === 2) {
        return { field, before: value[0], after: value[1] };
      }
      return { field, before: null, after: value };
    }),
  };
}

/** Kompakte Textdarstellung eines Werts; `null` ⇒ `null` (Anzeige als Strich). */
export function formatValue(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return JSON.stringify(value);
}

/** Link zur Objektseite der Betreiber-Oberfläche (oder `null`, wenn es keine gibt). */
export function staffEntityHref(
  entityType: AuditEntityType,
  entityId: number | null,
): string | null {
  if (entityId === null) return null;
  switch (entityType) {
    case 'site':
      return `/sites/${entityId}`;
    case 'vlan':
      return `/vlans/${entityId}`;
    case 'customer':
      return `/customers/${entityId}`;
    case 'prefix':
      return `/prefixes/${entityId}`;
    case 'network':
      return `/networks/${entityId}`;
    case 'user':
      return `/admin/users/${entityId}`;
    case 'vpn_tunnel':
      return `/vpn/tunnels/${entityId}`;
    default:
      return null;
  }
}
