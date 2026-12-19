import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { resetSystemStateCache, systemStateService } from '@/server/services/system-state';

describe('systemStateService', () => {
  it('liest die von migrate.mjs geschriebene Schema-Meta', async () => {
    expect(await systemStateService.get('schema_meta')).toMatchObject({ minAppVersion: '0.1.0' });
    expect(await systemStateService.get('auth_policy')).toBeNull();
  });

  it('schreibt und überschreibt Werte', async () => {
    await systemStateService.set('auth_policy', { requireStaff2fa: true }, 7);
    await systemStateService.set('auth_policy', { requireStaff2fa: false }, 8);
    expect(await systemStateService.get('auth_policy')).toEqual({ requireStaff2fa: false });
  });

  it('erkennt den Wartungsmodus, den ipamctl per SQL setzt', async () => {
    expect(await systemStateService.isMaintenance()).toBe(false);
    await getDb().execute(
      sql`INSERT INTO system_state (state_key, value) VALUES ('maintenance', ${JSON.stringify({ enabled: true, reason: 'update 0.1.0 → 0.2.0', since: new Date().toISOString(), jobId: 'upd-20261219T101500Z-ab12cd' })})
          ON DUPLICATE KEY UPDATE value = VALUES(value)`,
    );
    resetSystemStateCache();
    expect(await systemStateService.isMaintenance()).toBe(true);
    await systemStateService.set(
      'maintenance',
      { enabled: false, reason: null, since: null, jobId: null },
      null,
    );
    expect(await systemStateService.isMaintenance()).toBe(false);
  });
});
