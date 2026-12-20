import { describe, expect, it } from 'vitest';
import { requireRecentAuth } from '@/server/auth/context';
import { assertSameOrigin, safeReturnTo } from '@/server/auth/csrf';
import { parseDevActorSpec } from '@/server/auth/dev-auth';
import { visibilityFor, systemVisibility } from '@/server/authz/visibility';
import {
  ForbiddenError,
  NotImplementedError,
  ReauthRequiredError,
  notImplementedService,
} from '@/server/errors';
import { clientIpFromForwardedFor } from '@/server/http/request-meta';
import { customerActor, staffActor } from '@tests/factories/actors';

describe('requireRecentAuth', () => {
  const now = new Date('2026-12-19T12:00:00Z');
  const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

  it('akzeptiert frische Anmeldungen und lehnt alte ab', () => {
    expect(() =>
      requireRecentAuth({ authMethod: 'password', reauthAt: minutesAgo(4) }, 5, now),
    ).not.toThrow();
    expect(() =>
      requireRecentAuth({ authMethod: 'password', reauthAt: minutesAgo(6) }, 5, now),
    ).toThrow(ReauthRequiredError);
    expect(() =>
      requireRecentAuth({ authMethod: 'entra', reauthAt: minutesAgo(14) }, 15, now),
    ).not.toThrow();
    expect(() => requireRecentAuth({ authMethod: 'password', reauthAt: null }, 15, now)).toThrow(
      ReauthRequiredError,
    );
  });

  it('API-Tokens können nie re-authentifizieren; Systemakteure sind ausgenommen', () => {
    expect(() => requireRecentAuth({ authMethod: 'api_token', reauthAt: now }, 5, now)).toThrow(
      ReauthRequiredError,
    );
    expect(() => requireRecentAuth({ authMethod: 'system', reauthAt: null }, 5, now)).not.toThrow();
  });
});

describe('CSRF und Rücksprungziele', () => {
  const request = (method: string, headers: Record<string, string> = {}) =>
    new Request('http://localhost:3000/api/v1/sites', { method, headers });

  it('lässt GET und gleiche Herkunft zu, lehnt fremde Herkunft ab', () => {
    expect(() => assertSameOrigin(request('GET'))).not.toThrow();
    expect(() =>
      assertSameOrigin(request('POST', { origin: 'http://localhost:3000' })),
    ).not.toThrow();
    expect(() => assertSameOrigin(request('POST', { origin: 'https://evil.example' }))).toThrow(
      ForbiddenError,
    );
    expect(() =>
      assertSameOrigin(
        request('POST', { 'sec-fetch-site': 'cross-site', origin: 'http://localhost:3000' }),
      ),
    ).toThrow(ForbiddenError);
    expect(() => assertSameOrigin(request('DELETE'))).toThrow(ForbiddenError);
    expect(() =>
      assertSameOrigin(request('POST', { authorization: 'Bearer ipam_pat_x_y' })),
    ).not.toThrow();
  });

  it('erlaubt nur relative Rücksprungziele', () => {
    expect(safeReturnTo('/prefixes/3')).toBe('/prefixes/3');
    for (const bad of [
      'https://evil.example',
      '//evil.example',
      '/\\evil',
      'javascript:alert(1)',
      '',
      null,
    ]) {
      expect(safeReturnTo(bad)).toBe('/');
    }
  });

  it('liest die Client-IP nur aus den vertrauenswürdigen Proxy-Einträgen', () => {
    expect(clientIpFromForwardedFor('203.0.113.5', 1)).toBe('203.0.113.5');
    expect(clientIpFromForwardedFor('6.6.6.6, 203.0.113.5', 1)).toBe('203.0.113.5');
    expect(clientIpFromForwardedFor('6.6.6.6, 203.0.113.5, 10.0.0.1', 2)).toBe('203.0.113.5');
    expect(clientIpFromForwardedFor(null, 1)).toBeNull();
    expect(clientIpFromForwardedFor('203.0.113.5', 0)).toBeNull();
  });
});

describe('Dev-Attrappe', () => {
  it('liest Rollen mit Scope', () => {
    expect(parseDevActorSpec('superadmin')).toMatchObject({ userType: 'staff' });
    expect(parseDevActorSpec('operator@site:3,readonly').grants).toHaveLength(2);
    expect(parseDevActorSpec('customer_admin@customer:7')).toMatchObject({
      userType: 'customer',
      grants: [{ role: 'customer_admin', scope: { type: 'customer', customerId: 7 } }],
    });
  });

  it('lehnt unzulässige Kombinationen ab', () => {
    for (const bad of [
      '',
      'root',
      'superadmin@site:1',
      'customer_admin',
      'netadmin@customer:1',
      'operator@site:x',
    ]) {
      expect(() => parseDevActorSpec(bad), bad).toThrow();
    }
  });
});

describe('Sichtbarkeit und Stubs', () => {
  it('leitet die Sicht aus den Grants ab', () => {
    expect(visibilityFor(staffActor('readonly')).kind).toBe('all');
    expect(visibilityFor(staffActor('operator', { siteIds: [1, 2] }))).toMatchObject({
      kind: 'sites',
      siteIds: [1, 2],
    });
    expect(visibilityFor(customerActor('customer_user', [5, 6]))).toMatchObject({
      kind: 'customers',
      customerIds: [5, 6],
    });
    expect(() => systemVisibility(' ')).toThrow();
    expect(systemVisibility('migration')).toMatchObject({ kind: 'all', systemReason: 'migration' });
  });

  it('Vertrags-Stubs werfen „not implemented: AP-xx“', () => {
    const stub = notImplementedService<{ run(): void }>('AP-99', 'demoService');
    expect(() => stub.run()).toThrow(NotImplementedError);
    expect(() => stub.run()).toThrow('not implemented: AP-99 (demoService.run)');
  });
});
