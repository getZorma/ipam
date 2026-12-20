/**
 * Property-Tests der IP-Bibliothek (AP-01) mit fast-check.
 * Generatoren stehen hier statt in einer eigenen Datei, weil Nicht-Testdateien unter
 * `src/lib/ip/` keine Abhängigkeiten außer ipaddr.js haben dürfen (Regel `ip-lib-is-pure`).
 */
import * as fc from 'fast-check';
import ipaddr from 'ipaddr.js';
import { describe, expect, it } from 'vitest';
import {
  IpParseError,
  alignUp,
  bitLength,
  candidateAncestors,
  compareAddresses,
  containsAddress,
  containsRange,
  findFreeBlocks,
  formatAddress,
  formatPrefix,
  freeRanges,
  fromBytes,
  hostMask,
  isReservedHostAddress,
  makePrefix,
  maxValue,
  nextFreeAddresses,
  nextFreePrefixes,
  overlaps,
  parseAddress,
  parsePrefix,
  rangeSize,
  rangeToPrefixes,
  splitPrefix,
  toBytes,
  tryParseAddress,
  usableRange,
  type IpAddress,
  type IpFamily,
  type IpPrefix,
  type IpRange,
} from './index';

const RUNS = { numRuns: 300 };

// --- Generatoren ----------------------------------------------------------------------

const familyArb: fc.Arbitrary<IpFamily> = fc.constantFrom<IpFamily>(4, 6);

/** IPv6-Wert mit gehäuften Nullgruppen, damit `::`-Kompression oft vorkommt. */
const v6ValueArb = fc
  .array(fc.oneof(fc.constant(0), fc.constant(0), fc.integer({ min: 0, max: 0xffff })), {
    minLength: 8,
    maxLength: 8,
  })
  .map((groups) => groups.reduce((acc, g) => (acc << 16n) | BigInt(g), 0n));

const isMappedValue = (value: bigint): boolean => value >> 32n === 0xffffn;

const v4AddressArb: fc.Arbitrary<IpAddress> = fc
  .bigInt({ min: 0n, max: maxValue(4) })
  .map((value) => ({ family: 4 as const, value }));

/** IPv6-Adresse ohne den IPv4-mapped-Bereich (der ist als Eingabe verboten). */
const v6AddressArb: fc.Arbitrary<IpAddress> = fc
  .oneof(v6ValueArb, fc.bigInt({ min: 0n, max: maxValue(6) }))
  .filter((value) => !isMappedValue(value))
  .map((value) => ({ family: 6 as const, value }));

const addressArb: fc.Arbitrary<IpAddress> = fc.oneof(v4AddressArb, v6AddressArb);

function prefixArbOf(family: IpFamily, minLen = 0, maxLen: number = bitLength(family)) {
  const source = family === 4 ? v4AddressArb : v6AddressArb;
  return fc
    .tuple(source, fc.integer({ min: minLen, max: maxLen }))
    .map(([a, len]) => makePrefix(family, a.value, len));
}

const prefixArb: fc.Arbitrary<IpPrefix> = fc.oneof(prefixArbOf(4), prefixArbOf(6));

/**
 * Container plus disjunkte Kinder innerhalb des Containers (zufällige Blöcke, gierig ohne
 * Überlappung gefiltert). `hostBits` begrenzt die Containergröße, damit Brute-Force-Vergleiche
 * möglich bleiben.
 */
function containerWithChildrenArb(opts: { maxHostBits: number; maxChildren?: number }) {
  return familyArb
    .chain((family) =>
      fc.tuple(
        fc.constant(family),
        fc.integer({ min: 0, max: Math.min(opts.maxHostBits, bitLength(family)) }),
      ),
    )
    .chain(([family, hostBits]) => {
      const len = bitLength(family) - hostBits;
      const container = prefixArbOf(family, len, len);
      return fc.tuple(
        container,
        fc.array(
          fc.tuple(
            fc.bigInt({ min: 0n, max: (1n << BigInt(hostBits)) - 1n }),
            fc.integer({ min: len, max: bitLength(family) }),
          ),
          { maxLength: opts.maxChildren ?? 12 },
        ),
      );
    })
    .map(([container, raw]) => {
      const children: IpPrefix[] = [];
      for (const [offset, len] of raw) {
        const child = makePrefix(container.family, container.start + offset, len);
        if (!children.some((c) => overlaps(c, child))) children.push(child);
      }
      return { container, children };
    });
}

/** Beliebiger Bereich innerhalb von `outer`. */
function subRangeArb(outer: IpRange): fc.Arbitrary<IpRange> {
  const span = outer.end - outer.start;
  return fc
    .tuple(fc.bigInt({ min: 0n, max: span }), fc.bigInt({ min: 0n, max: span }))
    .map(([a, b]) => {
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      return { family: outer.family, start: outer.start + lo, end: outer.start + hi };
    });
}

// --- Hilfen ---------------------------------------------------------------------------

const groupsOf = (value: bigint): number[] =>
  Array.from({ length: 8 }, (_, i) => Number((value >> BigInt((7 - i) * 16)) & 0xffffn));

const isAlignedBlock = (p: IpPrefix): boolean =>
  (p.start & hostMask(p.family, p.prefixLen)) === 0n &&
  p.end === (p.start | hostMask(p.family, p.prefixLen));

const sumSizes = (ranges: readonly IpRange[]): bigint =>
  ranges.reduce((acc, r) => acc + rangeSize(r), 0n);

const pairwiseDisjoint = (ranges: readonly IpRange[]): boolean =>
  ranges.every((a, i) => ranges.every((b, j) => i === j || !overlaps(a, b)));

const ascending = (ranges: readonly IpRange[]): boolean =>
  ranges.every((r, i) => i === 0 || ranges[i - 1]!.end < r.start);

// --- Parsen und Formatieren -----------------------------------------------------------

describe('Parsen ∘ Formatieren', () => {
  it('ist die Identität für alle zulässigen Adressen', () => {
    fc.assert(
      fc.property(addressArb, (a) => {
        expect(parseAddress(formatAddress(a))).toEqual(a);
      }),
      RUNS,
    );
  });

  it('formatiert IPv6 wie die RFC-5952-Ausgabe von ipaddr.js', () => {
    fc.assert(
      fc.property(v6AddressArb, (a) => {
        const reference = ipaddr.fromByteArray([...toBytes(6, a.value)]) as ipaddr.IPv6;
        expect(formatAddress(a)).toBe(reference.toRFC5952String());
      }),
      RUNS,
    );
  });

  it('RFC 5952: klein, ohne führende Nullen, „::“ nur für ≥ 2 Nullgruppen', () => {
    fc.assert(
      fc.property(v6AddressArb, (a) => {
        const text = formatAddress(a);
        expect(text).toBe(text.toLowerCase());
        expect(text.split('::').length).toBeLessThanOrEqual(2);
        for (const group of text.split(':')) {
          if (group !== '') expect(group).toMatch(/^(0|[1-9a-f][0-9a-f]{0,3})$/);
        }
        if (text.includes('::')) {
          const present = text.split(':').filter((g) => g !== '').length;
          expect(8 - present).toBeGreaterThanOrEqual(2);
        }
      }),
      RUNS,
    );
  });

  it('liefert für jede Schreibweise derselben Adresse dieselbe kanonische Form', () => {
    const variantArb = fc.tuple(
      v6AddressArb,
      fc.boolean(),
      fc.boolean(),
      fc.integer({ min: 0, max: 4 }),
    );
    fc.assert(
      fc.property(variantArb, ([a, upper, embedV4, pad]) => {
        const groups = groupsOf(a.value).map((g) => g.toString(16).padStart(pad, '0'));
        let text = groups.join(':');
        if (embedV4) {
          const low = a.value & 0xffffffffn;
          const v4 = formatAddress({ family: 4, value: low });
          text = `${groups.slice(0, 6).join(':')}:${v4}`;
        }
        if (upper) text = text.toUpperCase();
        const parsed = parseAddress(`  ${text} `);
        expect(parsed).toEqual(a);
        expect(formatAddress(parsed)).toBe(formatAddress(a));
      }),
      RUNS,
    );
  });

  it('stimmt für reine Hex-Schreibweisen mit ipaddr.js überein', () => {
    fc.assert(
      fc.property(v6AddressArb, (a) => {
        const text = groupsOf(a.value)
          .map((g) => g.toString(16))
          .join(':');
        expect([...toBytes(6, parseAddress(text).value)]).toEqual(
          ipaddr.IPv6.parse(text).toByteArray(),
        );
      }),
      RUNS,
    );
  });

  it('Prefixe: parsePrefix ∘ formatPrefix = Identität', () => {
    fc.assert(
      fc.property(prefixArb, (p) => {
        expect(parsePrefix(formatPrefix(p))).toEqual(p);
      }),
      RUNS,
    );
  });

  it('Prefixe mit gesetzten Host-Bits werden abgelehnt', () => {
    fc.assert(
      fc.property(
        prefixArb.filter((p) => p.prefixLen < bitLength(p.family)),
        fc.bigInt({ min: 1n, max: maxValue(6) }),
        (p, offset) => {
          const value = p.start + (offset % rangeSize(p) || 1n);
          const text = `${formatAddress({ family: p.family, value })}/${p.prefixLen}`;
          if (p.family === 6 && value >> 32n === 0xffffn) return; // anderer Fehler
          expect(() => parsePrefix(text)).toThrow(
            expect.objectContaining({ code: 'host_bits_set' }),
          );
        },
      ),
      RUNS,
    );
  });
});

describe('strikte Eingaben', () => {
  it('IPv4: Kurzformen, führende Nullen, Hex und falsche Oktettzahl sind ungültig', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 255 }), { minLength: 4, maxLength: 4 }),
        fc.integer({ min: 0, max: 3 }),
        (octets, i) => {
          const withZero = octets.map((o, j) => (j === i ? `0${o}` : String(o))).join('.');
          expect(tryParseAddress(withZero)).toBeNull();
          const hex = octets.map((o, j) => (j === i ? `0x${o.toString(16)}` : String(o))).join('.');
          expect(tryParseAddress(hex)).toBeNull();
          expect(tryParseAddress(octets.slice(0, 3).join('.'))).toBeNull();
          expect(tryParseAddress(octets.slice(0, 2).join('.'))).toBeNull();
          expect(tryParseAddress([...octets, 1].join('.'))).toBeNull();
        },
      ),
      RUNS,
    );
  });

  it('IPv6: Zone-IDs und IPv4-mapped-Adressen sind ungültig', () => {
    fc.assert(
      fc.property(v6AddressArb, v4AddressArb, (a, v4) => {
        expect(() => parseAddress(`${formatAddress(a)}%eth0`)).toThrow(
          expect.objectContaining({ code: 'zone_id_not_allowed' }),
        );
        const mapped = `::ffff:${formatAddress(v4)}`;
        expect(() => parseAddress(mapped)).toThrow(
          expect.objectContaining({ code: 'ipv4_mapped_not_allowed' }),
        );
        const mappedHex = formatAddress({ family: 6, value: (0xffffn << 32n) | v4.value });
        expect(() => parseAddress(mappedHex)).toThrow(IpParseError);
      }),
      RUNS,
    );
  });

  it('beliebige Zeichenketten werfen nur IpParseError oder liefern eine gültige Adresse', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: fc.constantFrom(...'0123456789abcdefABCDEF:.%/ x'), maxLength: 50 }),
        (text) => {
          let parsed: IpAddress | null = null;
          try {
            parsed = parseAddress(text);
          } catch (error) {
            expect(error).toBeInstanceOf(IpParseError);
            return;
          }
          // Gelingt das Parsen, ist die Eingabe eine Schreibweise der kanonischen Form.
          expect(parseAddress(formatAddress(parsed))).toEqual(parsed);
        },
      ),
      { numRuns: 2000 },
    );
  });
});

// --- bigint ↔ BINARY(16) --------------------------------------------------------------

describe('toBytes / fromBytes', () => {
  it('sind verlustfrei', () => {
    fc.assert(
      fc.property(addressArb, (a) => {
        const bytes = toBytes(a.family, a.value);
        expect(bytes).toHaveLength(16);
        expect(fromBytes(a.family, bytes)).toBe(a.value);
      }),
      RUNS,
    );
  });

  it('byteweise Sortierung = numerische Sortierung', () => {
    fc.assert(
      fc.property(
        familyArb.chain((f) =>
          fc.tuple(f === 4 ? v4AddressArb : v6AddressArb, f === 4 ? v4AddressArb : v6AddressArb),
        ),
        ([a, b]) => {
          const byBytes = Math.sign(
            Buffer.compare(toBytes(a.family, a.value), toBytes(b.family, b.value)),
          );
          expect(byBytes).toBe(Math.sign(compareAddresses(a, b)));
        },
      ),
      RUNS,
    );
  });

  it('IPv4 belegt nur die unteren 4 Byte', () => {
    fc.assert(
      fc.property(v4AddressArb, (a) => {
        expect([...toBytes(4, a.value).slice(0, 12)].every((b) => b === 0)).toBe(true);
      }),
      RUNS,
    );
  });
});

// --- Kandidaten-Vorfahren -------------------------------------------------------------

describe('candidateAncestors', () => {
  it('enthält genau die enthaltenden Blöcke kürzerer Länge', () => {
    fc.assert(
      fc.property(
        prefixArb,
        fc.nat(),
        fc.bigInt({ min: 0n, max: maxValue(6) }),
        (p, lenSeed, valueSeed) => {
          const ancestors = candidateAncestors(p);
          expect(ancestors.map((a) => a.prefixLen)).toEqual(
            Array.from({ length: p.prefixLen }, (_, i) => p.prefixLen - 1 - i),
          );
          for (const a of ancestors) expect(containsRange(a, p)).toBe(true);
          // Beliebiger anderer Block kürzerer Länge: enthält p genau dann, wenn er Kandidat ist.
          if (p.prefixLen === 0) return;
          const len = lenSeed % p.prefixLen;
          const q = makePrefix(p.family, valueSeed & maxValue(p.family), len);
          const isCandidate = ancestors.some(
            (a) => a.start === q.start && a.prefixLen === q.prefixLen,
          );
          expect(isCandidate).toBe(containsRange(q, p));
        },
      ),
      RUNS,
    );
  });
});

// --- Nutzbarer Bereich ----------------------------------------------------------------

describe('usableRange / isReservedHostAddress', () => {
  it('reserviert genau Netz-/Broadcast- bzw. Anycast-Adresse', () => {
    fc.assert(
      fc.property(prefixArb, fc.bigInt({ min: 0n, max: maxValue(6) }), (net, seed) => {
        const usable = usableRange(net);
        expect(containsRange(net, usable)).toBe(true);
        const value = net.start + (seed % rangeSize(net));
        const address = { family: net.family, value };
        expect(isReservedHostAddress(net, address)).toBe(!containsAddress(usable, address));
        const fullyUsable = net.prefixLen >= bitLength(net.family) - 1;
        const reserved = rangeSize(net) - rangeSize(usable);
        expect(reserved).toBe(fullyUsable ? 0n : net.family === 4 ? 2n : 1n);
      }),
      RUNS,
    );
  });
});

// --- Ausrichten -----------------------------------------------------------------------

describe('alignUp', () => {
  it('liefert den kleinsten ausgerichteten Wert ≥ value oder null bei Überlauf', () => {
    fc.assert(
      fc.property(
        familyArb.chain((f) =>
          fc.tuple(
            fc.constant(f),
            fc.bigInt({ min: 0n, max: maxValue(f) }),
            fc.integer({ min: 0, max: bitLength(f) }),
          ),
        ),
        ([family, value, len]) => {
          const result = alignUp(family, value, len);
          const step = hostMask(family, len) + 1n;
          if (result === null) {
            expect(value + step - 1n > maxValue(family)).toBe(true);
            expect(value % step).not.toBe(0n);
            return;
          }
          expect(result >= value).toBe(true);
          expect(result % step).toBe(0n);
          expect(result - value < step).toBe(true);
        },
      ),
      RUNS,
    );
  });
});

// --- Zerlegen -------------------------------------------------------------------------

/** Kein Block lässt sich mit seinem Nachbarn zu einem größeren Block zusammenfassen. */
function expectMaximalBlocks(blocks: readonly IpPrefix[], isFree: (r: IpRange) => boolean) {
  for (const b of blocks) {
    expect(isAlignedBlock(b)).toBe(true);
    if (b.prefixLen === 0) continue;
    const parent = makePrefix(b.family, b.start, b.prefixLen - 1);
    expect(isFree(parent)).toBe(false);
  }
}

describe('rangeToPrefixes', () => {
  it('zerlegt lückenlos in maximale, aufsteigende Blöcke', () => {
    fc.assert(
      fc.property(
        prefixArb.chain((p) => subRangeArb(p)),
        (range) => {
          const blocks = rangeToPrefixes(range);
          expect(blocks[0]!.start).toBe(range.start);
          expect(blocks.at(-1)!.end).toBe(range.end);
          expect(ascending(blocks)).toBe(true);
          blocks.forEach((b, i) => i > 0 && expect(b.start).toBe(blocks[i - 1]!.end + 1n));
          expect(blocks.length).toBeLessThanOrEqual(2 * bitLength(range.family));
          expectMaximalBlocks(blocks, (r) => containsRange(range, r));
        },
      ),
      RUNS,
    );
  });
});

describe('splitPrefix', () => {
  it('zerlegt lückenlos in gleich große Kinder und wirft über dem Limit', () => {
    fc.assert(
      fc.property(
        prefixArb,
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 2048 }),
        (p, diff, limit) => {
          const newLen = p.prefixLen + diff;
          if (newLen > bitLength(p.family)) {
            expect(() => splitPrefix(p, newLen, limit)).toThrow(RangeError);
            return;
          }
          if (2 ** diff > limit) {
            expect(() => splitPrefix(p, newLen, limit)).toThrow(RangeError);
            return;
          }
          const children = splitPrefix(p, newLen, limit);
          expect(children).toHaveLength(2 ** diff);
          expect(children[0]!.start).toBe(p.start);
          expect(children.at(-1)!.end).toBe(p.end);
          children.forEach((c, i) => {
            expect(c.prefixLen).toBe(newLen);
            expect(isAlignedBlock(c)).toBe(true);
            if (i > 0) expect(c.start).toBe(children[i - 1]!.end + 1n);
          });
          expect(() => splitPrefix(p, p.prefixLen)).toThrow(RangeError);
        },
      ),
      RUNS,
    );
  });
});

// --- Freie Bereiche und Blöcke --------------------------------------------------------

describe('freeRanges', () => {
  it('entspricht der Brute-Force-Berechnung', () => {
    const arb = prefixArbOf(4, 22, 32).chain((net) =>
      fc.tuple(fc.constant(net), fc.array(subRangeArb(net), { maxLength: 10 })),
    );
    fc.assert(
      fc.property(arb, ([net, occupied]) => {
        const free = freeRanges(net, occupied);
        expect(ascending(free)).toBe(true);
        const expected: bigint[] = [];
        for (let v = net.start; v <= net.end; v++) {
          if (!occupied.some((o) => o.start <= v && v <= o.end)) expected.push(v);
        }
        const actual = free.flatMap((r) => {
          const out: bigint[] = [];
          for (let v = r.start; v <= r.end; v++) out.push(v);
          return out;
        });
        expect(actual).toEqual(expected);
        // Maximal: zwischen zwei freien Abschnitten liegt immer etwas Belegtes.
        free.forEach((r, i) => i > 0 && expect(r.start > free[i - 1]!.end + 1n).toBe(true));
      }),
      { numRuns: 150 },
    );
  });
});

describe('findFreeBlocks', () => {
  it('ist disjunkt, ausgerichtet, minimal und füllt mit den Kindern den Container', () => {
    fc.assert(
      fc.property(containerWithChildrenArb({ maxHostBits: 24 }), ({ container, children }) => {
        const free = findFreeBlocks(container, children);
        expect(ascending(free)).toBe(true);
        for (const b of free) {
          expect(containsRange(container, b)).toBe(true);
          expect(children.some((c) => overlaps(c, b))).toBe(false);
        }
        expect(pairwiseDisjoint([...free, ...children])).toBe(true);
        expect(sumSizes(free) + sumSizes(children)).toBe(rangeSize(container));
        expectMaximalBlocks(
          free,
          (r) => containsRange(container, r) && !children.some((c) => overlaps(c, r)),
        );
      }),
      RUNS,
    );
  });

  it('funktioniert in großen IPv6-Containern', () => {
    fc.assert(
      fc.property(
        containerWithChildrenArb({ maxHostBits: 128, maxChildren: 30 }),
        ({ container, children }) => {
          const free = findFreeBlocks(container, children);
          expect(sumSizes(free) + sumSizes(children)).toBe(rangeSize(container));
          expect(pairwiseDisjoint([...free, ...children])).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('nextFreePrefixes', () => {
  const scenario = containerWithChildrenArb({ maxHostBits: 10 }).chain(({ container, children }) =>
    fc.tuple(
      fc.constant(container),
      fc.constant(children),
      fc.integer({ min: container.prefixLen, max: bitLength(container.family) }),
      fc.integer({ min: 1, max: 20 }),
    ),
  );

  /** Alle freien, ausgerichteten Blöcke der Länge `len` – Brute Force. */
  function bruteForce(container: IpPrefix, children: readonly IpRange[], len: number): IpPrefix[] {
    const size = 1n << BigInt(bitLength(container.family) - len);
    const out: IpPrefix[] = [];
    for (let start = container.start; start <= container.end; start += size) {
      const block = makePrefix(container.family, start, len);
      if (!children.some((c) => overlaps(c, block))) out.push(block);
    }
    return out;
  }

  it('first_fit liefert die ersten freien Blöcke aufsteigend', () => {
    fc.assert(
      fc.property(scenario, ([container, children, len, count]) => {
        const result = nextFreePrefixes(container, children, len, count, 'first_fit');
        expect(result).toEqual(bruteForce(container, children, len).slice(0, count));
      }),
      RUNS,
    );
  });

  it('best_fit überlappt kein Kind und nutzt den kleinsten passenden freien Block', () => {
    fc.assert(
      fc.property(scenario, ([container, children, len, count]) => {
        const result = nextFreePrefixes(container, children, len, count, 'best_fit');
        const available = bruteForce(container, children, len);
        expect(result).toHaveLength(Math.min(count, available.length));
        for (const r of result) {
          expect(r.prefixLen).toBe(len);
          expect(isAlignedBlock(r)).toBe(true);
          expect(containsRange(container, r)).toBe(true);
          expect(children.some((c) => overlaps(c, r))).toBe(false);
        }
        expect(pairwiseDisjoint(result)).toBe(true);
        if (result.length > 0) {
          const fitting = findFreeBlocks(container, children).filter((b) => b.prefixLen <= len);
          const smallest = Math.max(...fitting.map((b) => b.prefixLen));
          const host = fitting.find((b) => containsRange(b, result[0]!))!;
          expect(host.prefixLen).toBe(smallest);
        }
      }),
      RUNS,
    );
  });

  it('first_fit überlappt auch in großen IPv6-Containern kein Kind', () => {
    fc.assert(
      fc.property(
        containerWithChildrenArb({ maxHostBits: 128, maxChildren: 30 }).chain(
          ({ container, children }) =>
            fc.tuple(
              fc.constant(container),
              fc.constant(children),
              fc.integer({ min: container.prefixLen, max: bitLength(container.family) }),
              fc.constantFrom<'first_fit' | 'best_fit'>('first_fit', 'best_fit'),
            ),
        ),
        ([container, children, len, strategy]) => {
          const result = nextFreePrefixes(container, children, len, 5, strategy);
          for (const r of result) expect(children.some((c) => overlaps(c, r))).toBe(false);
          expect(pairwiseDisjoint(result)).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe('nextFreeAddresses', () => {
  const scenario = familyArb
    .chain((family) => prefixArbOf(family, bitLength(family) - 9, bitLength(family)))
    .chain((net) =>
      fc.tuple(
        fc.constant(net),
        fc.array(
          fc.bigInt({ min: 0n, max: rangeSize(net) - 1n }).map((o) => net.start + o),
          { maxLength: 60 },
        ),
        fc.array(subRangeArb(net), { maxLength: 3 }),
        fc.integer({ min: 1, max: 40 }),
      ),
    );

  it('überspringt belegte, gesperrte und reservierte Adressen (Brute Force)', () => {
    fc.assert(
      fc.property(scenario, ([net, occupied, blocked, count]) => {
        const usable = usableRange(net);
        const expected: bigint[] = [];
        for (let v = usable.start; v <= usable.end && expected.length < count; v++) {
          if (occupied.includes(v)) continue;
          if (blocked.some((b) => b.start <= v && v <= b.end)) continue;
          expected.push(v);
        }
        const result = nextFreeAddresses(net, occupied, blocked, count);
        expect(result.map((a) => a.value)).toEqual(expected);
        for (const a of result) {
          expect(a.family).toBe(net.family);
          expect(isReservedHostAddress(net, a)).toBe(false);
        }
      }),
      RUNS,
    );
  });
});
