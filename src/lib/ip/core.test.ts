import { describe, expect, it } from 'vitest';
import {
  IpParseError,
  candidateAncestors,
  containsAddress,
  formatAddress,
  formatNetmask,
  formatPrefix,
  fromBytes,
  makePrefix,
  normalizeMac,
  overlaps,
  parseAddress,
  parseInterface,
  parsePrefix,
  rangeSize,
  toBytes,
  tryParseAddress,
} from './index';

// Beispieltests; die Property-Tests stehen in ip.property.test.ts.
describe('lib/ip – Grundfunktionen', () => {
  it('parst und formatiert IPv4 kanonisch', () => {
    const a = parseAddress('10.1.2.3');
    expect(a).toEqual({ family: 4, value: 0x0a010203n });
    expect(formatAddress(a)).toBe('10.1.2.3');
  });

  it('lehnt IPv4-Kurz- und Oktalformen ab', () => {
    for (const bad of ['10.1', '010.1.2.3', '10.1.2.3.4', '256.1.1.1', '', ' ']) {
      expect(tryParseAddress(bad), bad).toBeNull();
    }
  });

  it('formatiert IPv6 nach RFC 5952', () => {
    expect(formatAddress(parseAddress('2001:0DB8:0000:0000:0000:0000:0000:0001'))).toBe(
      '2001:db8::1',
    );
    expect(formatAddress(parseAddress('2001:db8:0:1:0:0:0:1'))).toBe('2001:db8:0:1::1');
    expect(formatAddress(parseAddress('2001:db8:0:1:1:1:1:1'))).toBe('2001:db8:0:1:1:1:1:1');
    expect(formatAddress(parseAddress('::'))).toBe('::');
    expect(formatAddress(parseAddress('::1'))).toBe('::1');
    expect(formatAddress(parseAddress('fe80::'))).toBe('fe80::');
  });

  it('lehnt Zone-IDs und IPv4-mapped-Adressen ab', () => {
    expect(() => parseAddress('fe80::1%eth0')).toThrow(IpParseError);
    expect(() => parseAddress('::ffff:10.0.0.1')).toThrow(IpParseError);
  });

  it('parst Prefixe strikt (Host-Bits müssen 0 sein)', () => {
    const p = parsePrefix('10.0.0.0/24');
    expect(p).toEqual({ family: 4, start: 0x0a000000n, end: 0x0a0000ffn, prefixLen: 24 });
    expect(formatPrefix(p)).toBe('10.0.0.0/24');
    expect(rangeSize(p)).toBe(256n);
    expect(() => parsePrefix('10.0.0.1/24')).toThrow(IpParseError);
    expect(() => parsePrefix('10.0.0.0/33')).toThrow(IpParseError);
    expect(() => parsePrefix('10.0.0.0')).toThrow(IpParseError);
    expect(parseInterface('10.0.0.1/24').prefix).toEqual(p);
    expect(formatPrefix(parsePrefix('2001:db8::/48'))).toBe('2001:db8::/48');
    expect(formatPrefix(parsePrefix('::/0'))).toBe('::/0');
  });

  it('wandelt verlustfrei nach BINARY(16) und zurück', () => {
    const v4 = toBytes(4, 0x0a000001n);
    expect(Buffer.from(v4).toString('hex')).toBe('0000000000000000000000000a000001');
    expect(fromBytes(4, v4)).toBe(0x0a000001n);
    const v6 = parseAddress('2001:db8::1');
    expect(fromBytes(6, toBytes(6, v6.value))).toBe(v6.value);
    expect(() => fromBytes(4, toBytes(6, v6.value))).toThrow(RangeError);
  });

  it('berechnet Masken, Enthaltensein und Überlappung', () => {
    expect(formatNetmask(4, 24)).toBe('255.255.255.0');
    expect(formatNetmask(4, 0)).toBe('0.0.0.0');
    const net = parsePrefix('10.0.0.0/24');
    expect(containsAddress(net, parseAddress('10.0.0.255'))).toBe(true);
    expect(containsAddress(net, parseAddress('10.0.1.0'))).toBe(false);
    expect(containsAddress(net, parseAddress('::a00:1'))).toBe(false);
    expect(overlaps(net, parsePrefix('10.0.0.128/25'))).toBe(true);
    expect(overlaps(net, parsePrefix('10.0.1.0/24'))).toBe(false);
    expect(makePrefix(4, 0x0a0000ffn, 24)).toEqual(net);
  });

  it('liefert Kandidaten-Vorfahren absteigend nach Länge', () => {
    const ancestors = candidateAncestors(parsePrefix('10.1.2.0/24'));
    expect(ancestors).toHaveLength(24);
    expect(formatPrefix(ancestors[0]!)).toBe('10.1.2.0/23');
    expect(formatPrefix(ancestors[7]!)).toBe('10.1.0.0/16');
    expect(formatPrefix(ancestors[23]!)).toBe('0.0.0.0/0');
  });

  it('normalisiert MAC-Adressen', () => {
    expect(normalizeMac('AA-BB-CC-DD-EE-FF')).toBe('aa:bb:cc:dd:ee:ff');
    expect(normalizeMac('aabb.ccdd.eeff')).toBe('aa:bb:cc:dd:ee:ff');
    expect(normalizeMac('aabbccddeeff')).toBe('aa:bb:cc:dd:ee:ff');
    expect(normalizeMac('aa:bb:cc')).toBeNull();
  });

  it('liest eingebettete IPv4-Adressen nach RFC 4291 (nicht als mapped)', () => {
    expect(formatAddress(parseAddress('::1.2.3.4'))).toBe('::102:304');
    expect(formatAddress(parseAddress('64:ff9b::192.0.2.1'))).toBe('64:ff9b::c000:201');
    expect(formatAddress(parseAddress('1:2:3:4:5:6:1.2.3.4'))).toBe('1:2:3:4:5:6:102:304');
    for (const bad of [
      '::01.2.3.4',
      '::1.2.3',
      '1:2:3:4:5:6:7:1.2.3.4',
      '1.2.3.4::',
      '::1.2.3.4:1',
    ]) {
      expect(tryParseAddress(bad), bad).toBeNull();
    }
    expect(() => parseAddress('::ffff:0a00:0001')).toThrow(
      expect.objectContaining({ code: 'ipv4_mapped_not_allowed' }),
    );
  });

  it('lehnt fehlerhafte IPv6-Schreibweisen ab', () => {
    for (const bad of [
      ':::',
      '1:::2',
      '1::2::3',
      '12345::1',
      '1:2:3:4:5:6:7:8:9',
      '1:2:3:4:5:6:7',
      ':1:2:3:4:5:6:7',
      '1:2:3:4:5:6:7:',
      '::g',
      '[::1]',
      ':: 1',
      '0x1::',
      `${'0'.repeat(40)}::1`,
    ]) {
      expect(tryParseAddress(bad), bad).toBeNull();
    }
    // „::“ darf auch genau eine Nullgruppe ersetzen (RFC 4291), Ausgabe aber ohne.
    expect(formatAddress(parseAddress('1:2:3:4:5:6:7::'))).toBe('1:2:3:4:5:6:7:0');
    expect(formatAddress(parseAddress('1:0:0:2:0:0:0:3'))).toBe('1:0:0:2::3');
    expect(formatAddress(parseAddress('1:0:0:2:0:0:3:4'))).toBe('1::2:0:0:3:4');
  });

  it('lehnt Leerzeichen innerhalb von CIDR-Angaben ab', () => {
    expect(() => parsePrefix('10.0.0.0 /24')).toThrow(IpParseError);
    expect(() => parsePrefix('10.0.0.0/ 24')).toThrow(IpParseError);
    expect(() => parsePrefix('10.0.0.0/024')).toThrow(IpParseError);
    expect(() => parsePrefix('10.0.0.0/24/24')).toThrow(IpParseError);
    expect(parsePrefix(' 10.0.0.0/24 ')).toEqual(parsePrefix('10.0.0.0/24'));
  });

  it('MAC: Trennzeichen müssen einheitlich sein', () => {
    expect(normalizeMac('aa:bb-cc:dd:ee:ff')).toBeNull();
    expect(normalizeMac('aa:bb:cc:dd:ee:gg')).toBeNull();
    expect(normalizeMac(' AA:BB:CC:DD:EE:FF ')).toBe('aa:bb:cc:dd:ee:ff');
  });
});
