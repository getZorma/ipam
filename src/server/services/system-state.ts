/**
 * `system_state`: Wartungsmodus, Schema-Meta, Richtlinien, Update-Check.
 * In AP-00 implementiert und eingefroren, weil B1 (Wartungsmodus), B3 (2FA-Richtlinie),
 * B5 (Health) und B8 (Update-Check) parallel darauf aufbauen.
 */
import 'server-only';
import {
  SYSTEM_STATE_SCHEMAS,
  type SystemStateKey,
  type SystemStateService,
  type SystemStateValues,
} from '../contracts/system';
import { readSystemState, writeSystemState } from '../repo/system-state-repo';

const MAINTENANCE_CACHE_MS = 5_000;
let maintenanceCache: { value: boolean; expires: number } | undefined;

export const systemStateService: SystemStateService = {
  async get<K extends SystemStateKey>(key: K): Promise<SystemStateValues[K] | null> {
    const raw = await readSystemState(key);
    if (raw === null) return null;
    return SYSTEM_STATE_SCHEMAS[key].parse(raw) as SystemStateValues[K];
  },

  async set<K extends SystemStateKey>(
    key: K,
    value: SystemStateValues[K],
    updatedBy: number | null,
  ): Promise<void> {
    await writeSystemState(key, SYSTEM_STATE_SCHEMAS[key].parse(value), updatedBy);
    if (key === 'maintenance') maintenanceCache = undefined;
  },

  async isMaintenance(): Promise<boolean> {
    const now = Date.now();
    if (maintenanceCache && maintenanceCache.expires > now) return maintenanceCache.value;
    // `ipamctl` schreibt die Zeile direkt per SQL – deshalb nur kurz cachen.
    const state = await this.get('maintenance');
    const value = state?.enabled === true;
    maintenanceCache = { value, expires: now + MAINTENANCE_CACHE_MS };
    return value;
  },
};

/** Nur für Tests. */
export function resetSystemStateCache(): void {
  maintenanceCache = undefined;
}
