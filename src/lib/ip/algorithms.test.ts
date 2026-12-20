import { describe, expect, it } from 'vitest';
import {
  SPLIT_LIMIT,
  alignUp,
  classifySearchInput,
  findFreeBlocks,
  formatAddress,
  formatPrefix,
  freeRanges,
  isReservedHostAddress,
  nextFreeAddresses,
  nextFreePrefixes,
  parseAddress,
  parsePrefix,
  rangeToPrefixes,
  splitPrefix,
  usableRange,
  usableSize,
  type IpRange,
} from './index';

const p = parsePrefix;
const a = parseAddress;
const range = (from: string, to: string): IpRange => {
  const start = a(from);
  return { family: start.family, start: start.value, end: a(to).value };
};
const fmtRange = (r: IpRange) =>
  `${formatAddress({ family: r.family, value: r.start })}-${formatAddress({ family: r.family, value: r.end })}`;

describe('usableRange / usableSize', () => {
  it.each([
    ['10.0.0.0/24', '10.0.0.1-10.0.0.254', 254n],
    ['10.0.0.0/30', '10.0.0.1-10.0.0.2', 2n],
    ['10.0.0.0/31', '10.0.0.0-10.0.0.1', 2n],
    ['10.0.0.7/32', '10.0.0.7-10.0.0.7', 1n],
    ['2001:db8::/64', '2001:db8::1-2001:db8::ffff:ffff:ffff:ffff', (1n << 64n) - 1n],
    ['2001:db8::/126', '2001:db8::1-2001:db8::3', 3n],
    ['2001:db8::/127', '2001:db8::-2001:db8::1', 2n],
    ['2001:db8::5/128', '2001:db8::5-2001:db8::5', 1n],
  ])('%s', (cidr, expected, size) => {
    expect(fmtRange(usableRange(p(cidr)))).toBe(expected);
    expect(usableSize(p(cidr))).toBe(size);
  });

  it('lehnt ungültige Blöcke ab', () => {
    expect(() => usableRange({ family: 4, start: 1n, end: 2n, prefixLen: 31 })).toThrow(RangeError);
  });
});

describe('isReservedHostAddress', () => {
  it('IPv4: Netz- und Broadcastadresse bis /30', () => {
    const net = p('192.0.2.0/24');
    expect(isReservedHostAddress(net, a('192.0.2.0'))).toBe(true);
    expect(isReservedHostAddress(net, a('192.0.2.255'))).toBe(true);
    expect(isReservedHostAddress(net, a('192.0.2.1'))).toBe(false);
    expect(isReservedHostAddress(p('192.0.2.0/31'), a('192.0.2.0'))).toBe(false);
    expect(isReservedHostAddress(p('192.0.2.0/32'), a('192.0.2.0'))).toBe(false);
  });

  it('IPv6: nur Subnet-Router-Anycast bis /126', () => {
    const net = p('2001:db8::/64');
    expect(isReservedHostAddress(net, a('2001:db8::'))).toBe(true);
    expect(isReservedHostAddress(net, a('2001:db8::ffff:ffff:ffff:ffff'))).toBe(false);
    expect(isReservedHostAddress(p('2001:db8::/127'), a('2001:db8::'))).toBe(false);
  });

  it('Adressen außerhalb oder anderer Familie sind nicht „reserviert“', () => {
    expect(isReservedHostAddress(p('10.0.0.0/24'), a('10.0.1.0'))).toBe(false);
    expect(isReservedHostAddress(p('10.0.0.0/24'), a('::a00:0'))).toBe(false);
  });
});

describe('alignUp', () => {
  it('richtet auf Blockgrenzen aus', () => {
    expect(alignUp(4, a('10.0.0.1').value, 24)).toBe(a('10.0.1.0').value);
    expect(alignUp(4, a('10.0.1.0').value, 24)).toBe(a('10.0.1.0').value);
    expect(alignUp(4, a('255.255.255.1').value, 24)).toBeNull();
    expect(alignUp(6, (1n << 128n) - 1n, 128)).toBe((1n << 128n) - 1n);
    expect(alignUp(6, 1n, 0)).toBeNull();
    expect(alignUp(4, 0n, 0)).toBe(0n);
  });
});

describe('rangeToPrefixes', () => {
  it('zerlegt minimal', () => {
    expect(rangeToPrefixes(range('10.0.0.1', '10.0.0.254')).map(formatPrefix)).toEqual([
      '10.0.0.1/32',
      '10.0.0.2/31',
      '10.0.0.4/30',
      '10.0.0.8/29',
      '10.0.0.16/28',
      '10.0.0.32/27',
      '10.0.0.64/26',
      '10.0.0.128/26',
      '10.0.0.192/27',
      '10.0.0.224/28',
      '10.0.0.240/29',
      '10.0.0.248/30',
      '10.0.0.252/31',
      '10.0.0.254/32',
    ]);
    expect(rangeToPrefixes(range('0.0.0.0', '255.255.255.255')).map(formatPrefix)).toEqual([
      '0.0.0.0/0',
    ]);
    expect(
      rangeToPrefixes(range('::', 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')).map(formatPrefix),
    ).toEqual(['::/0']);
  });

  it('lehnt umgekehrte Bereiche ab', () => {
    expect(() => rangeToPrefixes({ family: 4, start: 2n, end: 1n })).toThrow(RangeError);
  });
});

describe('splitPrefix', () => {
  it('teilt in gleich große Kinder', () => {
    expect(splitPrefix(p('10.0.0.0/24'), 26).map(formatPrefix)).toEqual([
      '10.0.0.0/26',
      '10.0.0.64/26',
      '10.0.0.128/26',
      '10.0.0.192/26',
    ]);
  });

  it(`begrenzt auf ${SPLIT_LIMIT} Kinder`, () => {
    expect(splitPrefix(p('10.0.0.0/14'), 24)).toHaveLength(1024);
    expect(() => splitPrefix(p('10.0.0.0/13'), 24)).toThrow(RangeError);
    expect(() => splitPrefix(p('2001:db8::/48'), 64)).toThrow(RangeError);
    expect(() => splitPrefix(p('2001:db8::/48'), 64, 70_000)).not.toThrow();
    expect(() => splitPrefix(p('10.0.0.0/24'), 24)).toThrow(RangeError);
    expect(() => splitPrefix(p('10.0.0.0/24'), 33)).toThrow(RangeError);
  });
});

describe('freeRanges / findFreeBlocks', () => {
  it('fasst freie Abschnitte zusammen', () => {
    const net = p('10.0.0.0/24');
    const occupied = [
      range('10.0.0.1', '10.0.0.1'),
      range('10.0.0.100', '10.0.0.199'),
      range('10.0.0.150', '10.0.0.160'), // Überlappung erlaubt
      range('10.0.0.2', '10.0.0.9'),
      range('10.1.0.0', '10.1.0.9'), // außerhalb, wird ignoriert
    ];
    expect(freeRanges(usableRange(net), occupied).map(fmtRange)).toEqual([
      '10.0.0.10-10.0.0.99',
      '10.0.0.200-10.0.0.254',
    ]);
    expect(freeRanges(net, []).map(fmtRange)).toEqual(['10.0.0.0-10.0.0.255']);
    expect(freeRanges(net, [net])).toEqual([]);
  });

  it('wirft bei Familienmischung', () => {
    expect(() => freeRanges(p('10.0.0.0/24'), [p('::/128')])).toThrow(RangeError);
  });

  it('liefert maximale freie Blöcke eines Containers', () => {
    const container = p('10.0.0.0/16');
    const children = [p('10.0.1.0/24'), p('10.0.0.0/25'), p('10.0.128.0/17')];
    expect(findFreeBlocks(container, children).map(formatPrefix)).toEqual([
      '10.0.0.128/25',
      '10.0.2.0/23',
      '10.0.4.0/22',
      '10.0.8.0/21',
      '10.0.16.0/20',
      '10.0.32.0/19',
      '10.0.64.0/18',
    ]);
    expect(findFreeBlocks(container, []).map(formatPrefix)).toEqual(['10.0.0.0/16']);
  });
});

describe('nextFreePrefixes', () => {
  const container = p('10.0.0.0/16');
  const children = [p('10.0.0.0/24'), p('10.0.1.0/26'), p('10.0.4.0/22')];

  it('first_fit nimmt die erste Lücke', () => {
    expect(nextFreePrefixes(container, children, 24, 3).map(formatPrefix)).toEqual([
      '10.0.2.0/24',
      '10.0.3.0/24',
      '10.0.8.0/24',
    ]);
    expect(nextFreePrefixes(container, children, 26, 2, 'first_fit').map(formatPrefix)).toEqual([
      '10.0.1.64/26',
      '10.0.1.128/26',
    ]);
  });

  it('best_fit nimmt den kleinsten passenden Block', () => {
    // Freie Blöcke: 10.0.1.64/26, 10.0.1.128/25, 10.0.2.0/23, 10.0.8.0/21, …
    expect(nextFreePrefixes(container, children, 25, 2, 'best_fit').map(formatPrefix)).toEqual([
      '10.0.1.128/25',
      '10.0.2.0/25',
    ]);
    expect(nextFreePrefixes(container, children, 26, 1, 'best_fit').map(formatPrefix)).toEqual([
      '10.0.1.64/26',
    ]);
  });

  it('liefert weniger bei Erschöpfung und nichts für zu kurze Längen', () => {
    expect(nextFreePrefixes(p('10.0.0.0/24'), [p('10.0.0.0/25')], 25, 5)).toHaveLength(1);
    expect(nextFreePrefixes(p('10.0.0.0/24'), [p('10.0.0.0/24')], 25, 5)).toEqual([]);
    expect(nextFreePrefixes(container, [], 8, 1)).toEqual([]);
    expect(nextFreePrefixes(container, [], 16, 1).map(formatPrefix)).toEqual(['10.0.0.0/16']);
    expect(nextFreePrefixes(container, [], 24, 0)).toEqual([]);
    expect(() => nextFreePrefixes(container, [], 33, 1)).toThrow(RangeError);
  });

  it('läuft am Ende des Adressraums nicht über', () => {
    const top = p('255.255.255.0/24');
    expect(nextFreePrefixes(top, [], 26, 10)).toHaveLength(4);
    const top6 = p('ffff:ffff:ffff:ffff:ffff:ffff:ffff:fff0/124');
    expect(nextFreePrefixes(top6, [], 128, 100)).toHaveLength(16);
  });

  it('vergibt in einem IPv6-/32 schnell /64-Netze', () => {
    const big = p('2001:db8::/32');
    const kids = [p('2001:db8::/64'), p('2001:db8:0:1::/64'), p('2001:db8:0:3::/64')];
    expect(nextFreePrefixes(big, kids, 64, 3).map(formatPrefix)).toEqual([
      '2001:db8:0:2::/64',
      '2001:db8:0:4::/64',
      '2001:db8:0:5::/64',
    ]);
  });
});

describe('nextFreeAddresses', () => {
  it('überspringt belegte Adressen, DHCP-Bereiche und reservierte Adressen', () => {
    const net = p('10.0.0.0/28');
    const occupied = [a('10.0.0.1').value, a('10.0.0.3').value];
    const dhcp = [range('10.0.0.5', '10.0.0.10')];
    expect(nextFreeAddresses(net, occupied, dhcp, 10).map(formatAddress)).toEqual([
      '10.0.0.2',
      '10.0.0.4',
      '10.0.0.11',
      '10.0.0.12',
      '10.0.0.13',
      '10.0.0.14',
    ]);
  });

  it('/31, /32, /127 und /128 sind vollständig nutzbar', () => {
    expect(nextFreeAddresses(p('10.0.0.0/31'), [], [], 5).map(formatAddress)).toEqual([
      '10.0.0.0',
      '10.0.0.1',
    ]);
    expect(nextFreeAddresses(p('10.0.0.9/32'), [], [], 5).map(formatAddress)).toEqual(['10.0.0.9']);
    expect(nextFreeAddresses(p('2001:db8::/127'), [], [], 5).map(formatAddress)).toEqual([
      '2001:db8::',
      '2001:db8::1',
    ]);
    expect(nextFreeAddresses(p('2001:db8::7/128'), [], [], 5).map(formatAddress)).toEqual([
      '2001:db8::7',
    ]);
    expect(nextFreeAddresses(p('2001:db8::/64'), [], [], 1).map(formatAddress)).toEqual([
      '2001:db8::1',
    ]);
  });

  it('liefert nichts bei vollem Netz oder count ≤ 0', () => {
    const net = p('10.0.0.0/30');
    expect(nextFreeAddresses(net, [a('10.0.0.1').value, a('10.0.0.2').value], [], 3)).toEqual([]);
    expect(nextFreeAddresses(net, [], [], 0)).toEqual([]);
  });

  it('ist O(belegte Adressen): /64 mit 100 000 belegten Adressen', () => {
    const net = p('2001:db8::/64');
    const occupied: bigint[] = [];
    for (let i = 1n; i <= 100_000n; i++) occupied.push(net.start + i);
    occupied.reverse(); // unsortierte Eingabe
    const dhcp = [{ family: 6 as const, start: net.start + 100_001n, end: net.start + 100_010n }];
    const started = performance.now();
    const result = nextFreeAddresses(net, occupied, dhcp, 3);
    const elapsed = performance.now() - started;
    expect(result.map((r) => r.value - net.start)).toEqual([100_011n, 100_012n, 100_013n]);
    expect(elapsed).toBeLessThan(1000);
  });
});

describe('classifySearchInput', () => {
  it.each([
    ['10.0.0.1', 'address'],
    [' 2001:db8::1 ', 'address'],
    ['10.0.0.0/24', 'prefix'],
    ['10.0.0.1/24', 'prefix'],
    ['2001:db8::/48', 'prefix'],
    ['42', 'number'],
    ['123456789012', 'number'],
    ['aa:bb:cc:dd:ee:ff', 'mac'],
    ['AABB.CCDD.EEFF', 'mac'],
    ['aabbccddeeff', 'mac'],
    ['10.0.0', 'text'],
    ['router-1', 'text'],
    ['10.0.0.0/33', 'text'],
    ['', 'text'],
  ])('%s → %s', (input, kind) => {
    expect(classifySearchInput(input).kind).toBe(kind);
  });

  it('normalisiert die Treffer', () => {
    expect(classifySearchInput('10.0.0.1/24')).toEqual({
      kind: 'prefix',
      prefix: p('10.0.0.0/24'),
    });
    expect(classifySearchInput('AA-BB-CC-DD-EE-FF')).toEqual({
      kind: 'mac',
      mac: 'aa:bb:cc:dd:ee:ff',
    });
    expect(classifySearchInput(' 0042 ')).toEqual({ kind: 'number', value: 42 });
    expect(classifySearchInput(' foo bar ')).toEqual({ kind: 'text', text: 'foo bar' });
  });
});
