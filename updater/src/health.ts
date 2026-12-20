/** Readiness der App (`/api/health/ready`, `healthReadySchema`) aus Sicht des Updaters. */
import { healthReadySchema, type HealthReady } from '@zorma-ipam/updater-contract';

export type HealthProbe = (url: string) => Promise<HealthReady | null>;

export const fetchHealth: HealthProbe = async (url) => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    // 503 liefert ebenfalls einen auswertbaren Körper (z. B. inkompatibles Schema).
    const parsed = healthReadySchema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

export function isReadyFor(health: HealthReady | null, version: string): boolean {
  return (
    health !== null &&
    health.status === 'ok' &&
    health.schemaCompatible &&
    health.version === version
  );
}
