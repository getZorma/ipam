import { describe, expect, it } from 'vitest';
import { validateCidr, validateIpAddress } from './ip-validation';

describe('validateIpAddress', () => {
  it('akzeptiert leere Eingaben (Pflicht regelt das Schema)', () => {
    expect(validateIpAddress('  ')).toEqual({ ok: true, value: null, canonical: '' });
  });

  it('normalisiert auf die kanonische Schreibweise', () => {
    const result = validateIpAddress('2001:DB8:0:0:0:0:0:1');
    expect(result.ok && result.canonical).toBe('2001:db8::1');
    const v4 = validateIpAddress(' 10.0.0.1 ');
    expect(v4.ok && v4.canonical).toBe('10.0.0.1');
  });

  it.each(['10.0.1', '010.0.0.1', '10.0.0.256', '::ffff:10.0.0.1', 'fe80::1%eth0', 'abc'])(
    'lehnt %s ab',
    (text) => {
      expect(validateIpAddress(text)).toMatchObject({ ok: false, code: 'invalid_ip_address' });
    },
  );

  it('erzwingt die Familie', () => {
    expect(validateIpAddress('::1', 4)).toMatchObject({ ok: false, code: 'invalid_ipv4_address' });
    expect(validateIpAddress('10.0.0.1', 6)).toMatchObject({
      ok: false,
      code: 'invalid_ipv6_address',
    });
    expect(validateIpAddress('10.0.0.1', 4).ok).toBe(true);
  });
});

describe('validateCidr', () => {
  it('verlangt Host-Bits = 0', () => {
    expect(validateCidr('10.0.0.1/24')).toMatchObject({ ok: false, code: 'host_bits_set' });
    expect(validateCidr('10.0.0.0/24')).toMatchObject({ ok: true, canonical: '10.0.0.0/24' });
  });

  it('kanonisiert IPv6', () => {
    const result = validateCidr('2001:0DB8::/32');
    expect(result.ok && result.canonical).toBe('2001:db8::/32');
  });

  it('meldet ungültige Präfixlängen und Formen', () => {
    expect(validateCidr('10.0.0.0/33')).toMatchObject({ ok: false, code: 'invalid_prefix_length' });
    expect(validateCidr('10.0.0.0')).toMatchObject({ ok: false, code: 'invalid_prefix_length' });
    expect(validateCidr('foo/24')).toMatchObject({ ok: false, code: 'invalid_cidr' });
  });

  it('prüft Familie und Längenbereich', () => {
    expect(validateCidr('2001:db8::/32', { family: 4 })).toMatchObject({
      ok: false,
      code: 'invalid_ipv4_cidr',
    });
    expect(validateCidr('10.0.0.0/8', { minPrefixLen: 16 })).toMatchObject({
      ok: false,
      code: 'prefix_length_range',
      values: { min: 16, max: 32 },
    });
    expect(validateCidr('10.0.0.0/24', { minPrefixLen: 16, maxPrefixLen: 30 }).ok).toBe(true);
  });
});
