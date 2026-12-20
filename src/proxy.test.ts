/** Proxy (AP-B1): Security-Header, CSP-Nonce, Request-ID, Weiterleitung ohne Cookie. */
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { config, proxy } from './proxy';

const request = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest(new URL(path, 'http://localhost:3000'), init);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('proxy', () => {
  it('leitet Seitenaufrufe ohne Session-Cookie zum Login und merkt das Ziel', () => {
    vi.stubEnv('IPAM_DEV_AUTH', '');
    const response = proxy(request('/prefixes/3?tab=free'));
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get('location')!).pathname).toBe('/login');
    // Das Ziel steht im Cookie, nicht in der URL.
    expect(new URL(response.headers.get('location')!).search).toBe('');
    const cookie = response.cookies.get('ipam_return_to');
    expect(cookie?.value).toBe('/prefixes/3?tab=free');
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe('lax');
  });

  it('lässt öffentliche Seiten, Aufrufe mit Cookie und Nicht-Navigationen durch', () => {
    vi.stubEnv('IPAM_DEV_AUTH', '');
    expect(proxy(request('/login')).status).toBe(200);
    expect(proxy(request('/invite/abc')).status).toBe(200);
    expect(proxy(request('/prefixes', { headers: { cookie: 'ipam_session=x' } })).status).toBe(200);
    expect(
      proxy(request('/prefixes', { headers: { cookie: '__Host-ipam_session=x' } })).status,
    ).toBe(200);
    // Server Actions (POST) antworten selbst mit `unauthenticated`.
    expect(proxy(request('/prefixes', { method: 'POST' })).status).toBe(200);
  });

  it('prüft das Cookie nicht – ein beliebiger Wert genügt (keine Sicherheitsgrenze)', () => {
    vi.stubEnv('IPAM_DEV_AUTH', '');
    expect(
      proxy(request('/admin/users', { headers: { cookie: 'ipam_session=gefälscht' } })).status,
    ).toBe(200);
  });

  it('Dev-Attrappe: Dev-Cookie zählt nur mit IPAM_DEV_AUTH außerhalb der Produktion', () => {
    const withDevCookie = () =>
      proxy(request('/prefixes', { headers: { cookie: 'ipam_dev_actor=superadmin' } }));
    vi.stubEnv('IPAM_DEV_AUTH', '1');
    vi.stubEnv('NODE_ENV', 'development');
    expect(withDevCookie().status).toBe(200);
    vi.stubEnv('NODE_ENV', 'production');
    expect(withDevCookie().status).toBe(307);
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('IPAM_DEV_AUTH', '0');
    expect(withDevCookie().status).toBe(307);
  });

  it('setzt CSP mit frischem Nonce und reicht ihn an die Seite weiter', () => {
    const first = proxy(request('/login'));
    const second = proxy(request('/login'));
    const nonceOf = (response: Response) =>
      /'nonce-([^']+)'/.exec(response.headers.get('content-security-policy')!)?.[1];
    expect(nonceOf(first)).toMatch(/^[A-Za-z0-9+/=]{20,}$/);
    expect(nonceOf(first)).not.toBe(nonceOf(second));
    // Next.js liest Nonce und CSP aus den (überschriebenen) Request-Headern.
    expect(first.headers.get('x-middleware-request-x-nonce')).toBe(nonceOf(first));
    expect(first.headers.get('x-middleware-request-content-security-policy')).toBe(
      first.headers.get('content-security-policy'),
    );
    expect(first.headers.get('x-frame-options')).toBe('DENY');
    expect(first.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('übernimmt keinen Nonce vom Client', () => {
    const response = proxy(request('/login', { headers: { 'x-nonce': 'angreifer' } }));
    expect(response.headers.get('x-middleware-request-x-nonce')).not.toBe('angreifer');
    const api = proxy(request('/api/v1/sites', { headers: { 'x-nonce': 'angreifer' } }));
    expect(api.headers.get('x-middleware-request-x-nonce')).toBeNull();
  });

  it('vergibt eine Request-ID und übernimmt nur gültige vom Client', () => {
    const generated = proxy(request('/api/v1/sites'));
    const id = generated.headers.get('x-request-id')!;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(generated.headers.get('x-middleware-request-x-request-id')).toBe(id);

    const kept = proxy(request('/api/v1/sites', { headers: { 'x-request-id': 'abc-12345' } }));
    expect(kept.headers.get('x-request-id')).toBe('abc-12345');
    const rejected = proxy(
      request('/api/v1/sites', { headers: { 'x-request-id': 'nicht gueltig <script>' } }),
    );
    expect(rejected.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('API-Routen: keine Weiterleitung, restriktive CSP', () => {
    vi.stubEnv('IPAM_DEV_AUTH', '');
    const response = proxy(request('/api/v1/sites'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
  });

  it('HSTS nur bei HTTPS-BASE_URL', () => {
    vi.stubEnv('BASE_URL', 'https://ipam.example.test');
    expect(proxy(request('/login')).headers.get('strict-transport-security')).toBe(
      'max-age=31536000',
    );
    vi.stubEnv('BASE_URL', 'http://localhost:3000');
    expect(proxy(request('/login')).headers.get('strict-transport-security')).toBeNull();
  });

  it('der Matcher schließt statische Dateien aus', () => {
    const pattern = new RegExp(`^${config.matcher[0]}$`);
    for (const path of ['/login', '/prefixes/3', '/api/v1/sites', '/']) {
      expect(pattern.test(path), path).toBe(true);
    }
    for (const path of ['/_next/static/chunks/a.js', '/_next/image', '/icon.svg', '/favicon.ico']) {
      expect(pattern.test(path), path).toBe(false);
    }
  });
});
