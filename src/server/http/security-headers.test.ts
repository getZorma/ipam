import { describe, expect, it } from 'vitest';
import { RETURN_TO_COOKIE } from '../auth/csrf';
import { DEV_ACTOR_COOKIE } from '../auth/dev-auth';
import { SESSION_COOKIE, SESSION_COOKIE_DEV } from '../contracts/auth';
import { REQUEST_ID_HEADER as META_REQUEST_ID_HEADER } from './request-meta';
import {
  API_CSP,
  PROXY_DEV_ACTOR_COOKIE,
  PROXY_RETURN_TO_COOKIE,
  PROXY_SESSION_COOKIES,
  REQUEST_ID_HEADER,
  baseSecurityHeaders,
  buildPageCsp,
  isPublicPage,
  returnToFor,
} from './security-headers';

describe('Konstanten des Proxys', () => {
  it('stimmen mit den Originalen überein', () => {
    expect([...PROXY_SESSION_COOKIES]).toEqual([SESSION_COOKIE, SESSION_COOKIE_DEV]);
    expect(PROXY_DEV_ACTOR_COOKIE).toBe(DEV_ACTOR_COOKIE);
    expect(PROXY_RETURN_TO_COOKIE).toBe(RETURN_TO_COOKIE);
    expect(REQUEST_ID_HEADER).toBe(META_REQUEST_ID_HEADER);
  });
});

describe('Content-Security-Policy', () => {
  const directives = (csp: string) =>
    Object.fromEntries(
      csp.split('; ').map((d) => {
        const [name, ...values] = d.split(' ');
        return [name!, values];
      }),
    );

  it('Produktion: Skripte nur mit Nonce, kein eval, kein Einbetten', () => {
    const csp = directives(buildPageCsp({ nonce: 'abc123', dev: false, https: true }));
    expect(csp['script-src']).toEqual(["'self'", "'nonce-abc123'", "'strict-dynamic'"]);
    expect(csp['script-src']).not.toContain("'unsafe-inline'");
    expect(csp['script-src']).not.toContain("'unsafe-eval'");
    expect(csp['default-src']).toEqual(["'self'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    expect(csp['base-uri']).toEqual(["'self'"]);
    expect(csp['form-action']).toEqual(["'self'"]);
    expect(csp['connect-src']).toEqual(["'self'"]);
    expect(csp).toHaveProperty('upgrade-insecure-requests');
  });

  it('Entwicklung: eval und WebSocket nur dort; ohne HTTPS kein Upgrade', () => {
    const csp = directives(buildPageCsp({ nonce: 'n', dev: true, https: false }));
    expect(csp['script-src']).toContain("'unsafe-eval'");
    expect(csp['connect-src']).toEqual(["'self'", 'ws:', 'wss:']);
    expect(csp).not.toHaveProperty('upgrade-insecure-requests');
  });

  it('API-Antworten laden nichts', () => {
    expect(API_CSP).toContain("default-src 'none'");
    expect(API_CSP).toContain("frame-ancestors 'none'");
  });

  it('Basis-Header: HSTS nur über HTTPS', () => {
    const https = baseSecurityHeaders({ https: true });
    expect(https['Strict-Transport-Security']).toBe('max-age=31536000');
    expect(https['X-Content-Type-Options']).toBe('nosniff');
    expect(https['X-Frame-Options']).toBe('DENY');
    expect(https['Referrer-Policy']).toBe('same-origin');
    expect(baseSecurityHeaders({ https: false })).not.toHaveProperty('Strict-Transport-Security');
  });
});

describe('Weiterleitung zum Login', () => {
  it('öffentliche Seiten brauchen kein Cookie', () => {
    for (const path of ['/login', '/login/2fa', '/invite/abc', '/reset-password/x', '/no-access']) {
      expect(isPublicPage(path), path).toBe(true);
    }
    for (const path of ['/', '/prefixes', '/loginx', '/portal', '/account/security']) {
      expect(isPublicPage(path), path).toBe(false);
    }
  });

  it('merkt nur relative Ziele der eigenen Anwendung', () => {
    expect(returnToFor('/prefixes/3', '?tab=free')).toBe('/prefixes/3?tab=free');
    expect(returnToFor('/', '')).toBeNull();
    expect(returnToFor('/login', '')).toBeNull();
    expect(returnToFor('/api/v1/sites', '')).toBeNull();
    expect(returnToFor('//evil.example', '')).toBeNull();
    expect(returnToFor('/a\\b', '')).toBeNull();
    expect(returnToFor('/a', `?x=${'y'.repeat(2000)}`)).toBeNull();
  });
});
