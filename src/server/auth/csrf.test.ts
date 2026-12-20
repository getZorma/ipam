/** CSRF (AP-B1): Herkunftsprüfung für Route Handler und Server Actions, `returnTo` nur relativ. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCache } from '../config/env';
import { ForbiddenError } from '../errors';
import { assertActionOrigin, assertSameOrigin, safeReturnTo } from './csrf';

const request = (
  method: string,
  headers: Record<string, string> = {},
  url = 'http://localhost:3000/api/v1/sites',
) => new Request(url, { method, headers });

const expectCsrf = (fn: () => void) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ForbiddenError);
    expect((error as ForbiddenError).code).toBe('csrf_failed');
    expect((error as ForbiddenError).status).toBe(403);
    return;
  }
  expect.fail('csrf_failed erwartet');
};

afterEach(() => {
  vi.unstubAllEnvs();
  process.env.BASE_URL = 'http://localhost:3000';
  resetEnvCache();
});

describe('assertSameOrigin (Route Handler)', () => {
  it('sichere Methoden sind nie betroffen', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      expect(() =>
        assertSameOrigin(request(method, { origin: 'https://evil.example' })),
      ).not.toThrow();
    }
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s: nur von der eigenen Herkunft', (method) => {
    expect(() =>
      assertSameOrigin(request(method, { origin: 'http://localhost:3000' })),
    ).not.toThrow();
    expect(() =>
      assertSameOrigin(
        request(method, { origin: 'http://localhost:3000', 'sec-fetch-site': 'same-origin' }),
      ),
    ).not.toThrow();
    expectCsrf(() => assertSameOrigin(request(method, { origin: 'https://evil.example' })));
    expectCsrf(() => assertSameOrigin(request(method, { origin: 'http://localhost:3001' })));
    expectCsrf(() => assertSameOrigin(request(method, { origin: 'https://localhost:3000' })));
    expectCsrf(() => assertSameOrigin(request(method, { origin: 'null' })));
    expectCsrf(() => assertSameOrigin(request(method, { origin: 'kein-url' })));
  });

  it('ohne Origin nur, wenn der Browser same-origin bestätigt', () => {
    expectCsrf(() => assertSameOrigin(request('POST')));
    expectCsrf(() => assertSameOrigin(request('POST', { 'sec-fetch-site': 'none' })));
    expect(() =>
      assertSameOrigin(request('POST', { 'sec-fetch-site': 'same-origin' })),
    ).not.toThrow();
  });

  it('Sec-Fetch-Site cross-site/same-site wird abgelehnt – auch mit passendem Origin', () => {
    for (const site of ['cross-site', 'same-site']) {
      expectCsrf(() =>
        assertSameOrigin(
          request('POST', { origin: 'http://localhost:3000', 'sec-fetch-site': site }),
        ),
      );
    }
  });

  it('Bearer-Requests sind CSRF-frei', () => {
    expect(() =>
      assertSameOrigin(
        request('POST', { authorization: 'Bearer ipam_pat_x_y', origin: 'https://evil.example' }),
      ),
    ).not.toThrow();
    // Andere Schemata nicht.
    expectCsrf(() => assertSameOrigin(request('POST', { authorization: 'Basic abc' })));
  });

  it('Produktion: maßgeblich ist allein BASE_URL, nicht der Host des Requests', () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.BASE_URL = 'https://ipam.example.test';
    resetEnvCache();
    const url = 'http://app:3000/api/v1/sites';
    expect(() =>
      assertSameOrigin(request('POST', { origin: 'https://ipam.example.test' }, url)),
    ).not.toThrow();
    expectCsrf(() => assertSameOrigin(request('POST', { origin: 'http://app:3000' }, url)));
    expectCsrf(() => assertSameOrigin(request('POST', { origin: 'https://evil.example' }, url)));
  });

  it('Entwicklung: zusätzlich der Host, unter dem der Request ankam (anderer Port)', () => {
    const url = 'http://localhost:3102/api/v1/sites';
    expect(() =>
      assertSameOrigin(request('POST', { origin: 'http://localhost:3102' }, url)),
    ).not.toThrow();
    expectCsrf(() => assertSameOrigin(request('POST', { origin: 'http://localhost:9999' }, url)));
  });
});

describe('assertActionOrigin (Server Actions)', () => {
  const headers = (values: Record<string, string>) => new Headers(values);

  it('passender Origin oder fehlender Origin sind erlaubt', () => {
    expect(() =>
      assertActionOrigin(headers({ origin: 'http://localhost:3000', host: 'localhost:3000' })),
    ).not.toThrow();
    expect(() => assertActionOrigin(headers({ host: 'localhost:3000' }))).not.toThrow();
    expect(() => assertActionOrigin(headers({}))).not.toThrow();
  });

  it('fremder Origin und cross-site werden abgelehnt', () => {
    expectCsrf(() =>
      assertActionOrigin(headers({ origin: 'https://evil.example', host: 'localhost:3000' })),
    );
    expectCsrf(() => assertActionOrigin(headers({ origin: 'null', host: 'localhost:3000' })));
    expectCsrf(() =>
      assertActionOrigin(headers({ 'sec-fetch-site': 'cross-site', host: 'localhost:3000' })),
    );
  });

  it('Produktion: nur BASE_URL – ein gefälschter Host-Header hilft nicht', () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.BASE_URL = 'https://ipam.example.test';
    resetEnvCache();
    expect(() =>
      assertActionOrigin(headers({ origin: 'https://ipam.example.test', host: 'app:3000' })),
    ).not.toThrow();
    expectCsrf(() =>
      assertActionOrigin(
        headers({
          origin: 'https://evil.example',
          host: 'evil.example',
          'x-forwarded-proto': 'https',
        }),
      ),
    );
  });
});

describe('safeReturnTo', () => {
  it('lässt nur relative Pfade zu', () => {
    expect(safeReturnTo('/prefixes/3?tab=free#x')).toBe('/prefixes/3?tab=free#x');
    for (const bad of [
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '\\\\evil.example',
      'javascript:alert(1)',
      'prefixes',
      '/a\r\nSet-Cookie: x=1',
      '',
      null,
      undefined,
    ]) {
      expect(safeReturnTo(bad), String(bad)).toBe('/');
    }
    expect(safeReturnTo('https://evil.example', '/portal')).toBe('/portal');
  });
});
