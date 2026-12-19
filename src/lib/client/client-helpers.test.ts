import { describe, expect, it, vi } from 'vitest';
import { formatAddressCount, formatCount, formatPercent } from './format';
import { writeLocaleCookie } from './locale';
import { hasReauthHandler, registerReauthHandler, requestReauth } from './reauth';

describe('reauth', () => {
  it('ohne Dialog ist die Antwort „nein“', async () => {
    expect(hasReauthHandler()).toBe(false);
    expect(await requestReauth()).toBe(false);
  });

  it('der angemeldete Dialog beantwortet die Anfrage; Abmelden hebt ihn auf', async () => {
    const handler = vi.fn().mockResolvedValue(true);
    const unregister = registerReauthHandler(handler);
    expect(await requestReauth({ maxAgeMinutes: 5 })).toBe(true);
    expect(handler).toHaveBeenCalledWith({ maxAgeMinutes: 5 });
    unregister();
    expect(hasReauthHandler()).toBe(false);
  });

  it('ein werfender Dialog gilt als abgebrochen', async () => {
    const unregister = registerReauthHandler(() => Promise.reject(new Error('x')));
    expect(await requestReauth()).toBe(false);
    unregister();
  });
});

describe('locale', () => {
  it('schreibt das Cookie ipam_locale', () => {
    const doc = { cookie: '' };
    writeLocaleCookie('en', doc);
    expect(doc.cookie).toMatch(/^ipam_locale=en; path=\/; max-age=\d+; samesite=lax$/);
  });
});

describe('format', () => {
  it('formatiert Mengen exakt auch über 2^53', () => {
    expect(formatCount('4294967296')).toBe('4.294.967.296');
    expect(formatCount('18446744073709551616')).toBe('18.446.744.073.709.551.616');
  });

  it('nennt Zweierpotenzen kompakt', () => {
    expect(formatAddressCount('256')).toBe('256');
    expect(formatAddressCount('18446744073709551616')).toBe('2^64');
    expect(formatAddressCount(1n << 24n)).toBe('2^24');
    expect(formatAddressCount('1000001')).toBe('1.000.001');
  });

  it('formatiert Prozent in der Sprache', () => {
    expect(formatPercent(12.54, 'de')).toMatch(/^12,5\s?%$/);
    expect(formatPercent(12.54, 'en')).toBe('12.5%');
  });
});
