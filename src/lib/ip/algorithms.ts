/**
 * Algorithmischer Teil der IP-Bibliothek (AP-01): nutzbare Bereiche, Ausrichten, freie Blöcke,
 * nächste freie Netze/Adressen, Teilen, Bereichszerlegung, Klassifikation von Sucheingaben.
 *
 * Reine Mathematik auf `bigint`; abgesichert durch Property-Tests (`algorithms.property.test.ts`).
 * Ungültige Argumente (falsche Familie, Bereich außerhalb des Adressraums, unzulässige
 * Präfixlänge) führen zu `RangeError` – das sind Programmierfehler, keine Benutzereingaben.
 */
import {
  bitLength,
  hostMask,
  maxValue,
  rangeSize,
  tryParseAddress,
  tryParsePrefix,
  parseInterface,
} from './core';
import { normalizeMac } from './mac';
import type {
  FreeBlockStrategy,
  IpAddress,
  IpFamily,
  IpPrefix,
  IpRange,
  SearchInputKind,
} from './types';

/** Standard-Obergrenze für {@link splitPrefix} (A §3.3). */
export const SPLIT_LIMIT = 1024;

// --- interne Hilfen -------------------------------------------------------------------

function assertFamily(family: IpFamily): void {
  if (family !== 4 && family !== 6) throw new RangeError(`Unbekannte Adressfamilie ${family}`);
}

function assertPrefixLen(family: IpFamily, prefixLen: number): void {
  if (!Number.isInteger(prefixLen) || prefixLen < 0 || prefixLen > bitLength(family)) {
    throw new RangeError(`Ungültige Präfixlänge /${prefixLen} für IPv${family}`);
  }
}

function assertRange(range: IpRange): void {
  assertFamily(range.family);
  if (range.start < 0n || range.end > maxValue(range.family) || range.start > range.end) {
    throw new RangeError(`Ungültiger IPv${range.family}-Bereich`);
  }
}

function assertPrefix(prefix: IpPrefix): void {
  assertRange(prefix);
  assertPrefixLen(prefix.family, prefix.prefixLen);
  const host = hostMask(prefix.family, prefix.prefixLen);
  if ((prefix.start & host) !== 0n || prefix.end !== (prefix.start | host)) {
    throw new RangeError(
      `Kein gültiger CIDR-Block: Start/Ende passen nicht zu /${prefix.prefixLen}`,
    );
  }
}

const compareBigint = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0);

/** Anzahl der Null-Bits am Ende (für 0 die volle Bitlänge). */
function trailingZeros(value: bigint, bits: number): number {
  if (value === 0n) return bits;
  let n = 0;
  let v = value;
  while ((v & 1n) === 0n) {
    v >>= 1n;
    n++;
  }
  return n;
}

/** ⌊log2(value)⌋ für value ≥ 1. */
function floorLog2(value: bigint): number {
  return value.toString(2).length - 1;
}

/**
 * Bereiche gleicher Familie auf `bounds` zuschneiden, sortieren und zusammenfassen
 * (überlappende und aneinandergrenzende Bereiche werden vereinigt).
 */
function normalizeRanges(bounds: IpRange, ranges: readonly IpRange[]): IpRange[] {
  const clipped: IpRange[] = [];
  for (const r of ranges) {
    if (r.family !== bounds.family) {
      throw new RangeError(`Familie IPv${r.family} passt nicht zu IPv${bounds.family}`);
    }
    if (r.start > r.end) throw new RangeError('Bereich mit start > end');
    if (r.end < bounds.start || r.start > bounds.end) continue;
    clipped.push({
      family: bounds.family,
      start: r.start < bounds.start ? bounds.start : r.start,
      end: r.end > bounds.end ? bounds.end : r.end,
    });
  }
  clipped.sort((a, b) => compareBigint(a.start, b.start));
  const merged: IpRange[] = [];
  for (const r of clipped) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end + 1n) {
      if (r.end > last.end) merged[merged.length - 1] = { ...last, end: r.end };
    } else {
      merged.push(r);
    }
  }
  return merged;
}

/** Lücken zwischen den (normalisierten) belegten Bereichen innerhalb von `bounds`. */
function gapsOf(bounds: IpRange, merged: readonly IpRange[]): IpRange[] {
  const gaps: IpRange[] = [];
  let cursor = bounds.start;
  for (const r of merged) {
    if (r.start > cursor) gaps.push({ family: bounds.family, start: cursor, end: r.start - 1n });
    cursor = r.end + 1n;
  }
  if (cursor <= bounds.end) gaps.push({ family: bounds.family, start: cursor, end: bounds.end });
  return gaps;
}

// --- Netze: nutzbarer Bereich ---------------------------------------------------------

/** Ab dieser Länge ist das ganze Netz nutzbar (IPv4 /31, /32; IPv6 /127, /128). */
function fullyUsableFrom(family: IpFamily): number {
  return bitLength(family) - 1;
}

/**
 * Nutzbarer Adressbereich eines Netzes (A §3.2):
 * IPv4 bis /30 ohne Netz- und Broadcastadresse; /31 und /32 vollständig;
 * IPv6 ab `::1` (Subnet-Router-Anycast ausgespart); /127 und /128 vollständig.
 */
export function usableRange(network: IpPrefix): IpRange {
  assertPrefix(network);
  const { family, start, end, prefixLen } = network;
  if (prefixLen >= fullyUsableFrom(family)) return { family, start, end };
  return { family, start: start + 1n, end: family === 4 ? end - 1n : end };
}

/** Anzahl nutzbarer Adressen ({@link usableRange}). */
export function usableSize(network: IpPrefix): bigint {
  return rangeSize(usableRange(network));
}

/**
 * Netz-/Broadcastadresse (IPv4 außer /31, /32) bzw. Subnet-Router-Anycast (IPv6 außer /127, /128) –
 * solche Adressen sind weder als Host noch als Gateway zulässig.
 * Adressen außerhalb des Netzes (oder anderer Familie) sind hier nicht „reserviert“ (`false`);
 * das Enthaltensein prüft der Aufrufer getrennt.
 */
export function isReservedHostAddress(network: IpPrefix, address: IpAddress): boolean {
  assertPrefix(network);
  if (address.family !== network.family) return false;
  if (address.value < network.start || address.value > network.end) return false;
  const usable = usableRange(network);
  return address.value < usable.start || address.value > usable.end;
}

// --- Ausrichten, Zerlegen -------------------------------------------------------------

/** Nächster auf `prefixLen` ausgerichteter Wert ≥ `value`; `null` bei Überlauf. */
export function alignUp(family: IpFamily, value: bigint, prefixLen: number): bigint | null {
  assertFamily(family);
  assertPrefixLen(family, prefixLen);
  if (value < 0n) throw new RangeError('Negativer Adresswert');
  const mask = hostMask(family, prefixLen);
  const aligned = (value + mask) & ~mask;
  return aligned > maxValue(family) ? null : aligned;
}

/** Zerlegt einen beliebigen Bereich in die minimale Liste von CIDR-Blöcken. */
export function rangeToPrefixes(range: IpRange): IpPrefix[] {
  assertRange(range);
  const bits = bitLength(range.family);
  const result: IpPrefix[] = [];
  let cursor = range.start;
  // Höchstens 2·bits Blöcke; Schleifenende über `cursor > end` bzw. Ende des Adressraums.
  for (;;) {
    const remaining = range.end - cursor + 1n;
    const hostBits = Math.min(trailingZeros(cursor, bits), floorLog2(remaining));
    const prefixLen = bits - hostBits;
    const end = cursor + (1n << BigInt(hostBits)) - 1n;
    result.push({ family: range.family, start: cursor, end, prefixLen });
    if (end >= range.end) return result;
    cursor = end + 1n;
  }
}

/**
 * Teilt einen Block in gleich große Kinder der Länge `newPrefixLen` (A §3.3).
 * @throws RangeError wenn `newPrefixLen` ≤ aktueller Länge oder mehr als `limit` Kinder entstünden
 */
export function splitPrefix(
  prefix: IpPrefix,
  newPrefixLen: number,
  limit = SPLIT_LIMIT,
): IpPrefix[] {
  assertPrefix(prefix);
  assertPrefixLen(prefix.family, newPrefixLen);
  if (newPrefixLen <= prefix.prefixLen) {
    throw new RangeError(`/${newPrefixLen} ist nicht länger als /${prefix.prefixLen}`);
  }
  const diff = newPrefixLen - prefix.prefixLen;
  // Vergleich in bigint: bei IPv6 kann 2^diff jede Zahl sprengen.
  if (1n << BigInt(diff) > BigInt(Math.max(0, Math.floor(limit)))) {
    throw new RangeError(`Teilen in /${newPrefixLen} ergäbe mehr als ${limit} Kinder`);
  }
  const count = 1 << diff;
  const size = 1n << BigInt(bitLength(prefix.family) - newPrefixLen);
  const result: IpPrefix[] = [];
  for (let i = 0; i < count; i++) {
    const start = prefix.start + BigInt(i) * size;
    result.push({ family: prefix.family, start, end: start + size - 1n, prefixLen: newPrefixLen });
  }
  return result;
}

// --- Freie Bereiche und Blöcke --------------------------------------------------------

/**
 * Freie Abschnitte innerhalb von `range`, wenn `occupied` (Einzeladressen als Bereich mit
 * start = end, DHCP-Bereiche …) abgezogen wird. Eingabe unsortiert erlaubt, Ausgabe aufsteigend.
 * Grundlage der Zeilen „frei: .10–.49 (40)“ in der Adresstabelle.
 * Überlappende Belegungen sind erlaubt; Teile außerhalb von `range` werden ignoriert.
 */
export function freeRanges(range: IpRange, occupied: readonly IpRange[]): IpRange[] {
  assertRange(range);
  return gapsOf(range, normalizeRanges(range, occupied));
}

/**
 * Freie Blöcke eines Containers als minimale Liste maximaler CIDR-Blöcke, aufsteigend.
 * @param children direkte Kinder (beliebige Reihenfolge, disjunkt, innerhalb des Containers)
 */
export function findFreeBlocks(container: IpPrefix, children: readonly IpRange[]): IpPrefix[] {
  assertPrefix(container);
  // Lücken sind durch belegte Adressen getrennt, daher ist die Zerlegung je Lücke global minimal.
  return freeRanges(container, children).flatMap(rangeToPrefixes);
}

/**
 * Nächste freie Netze der Länge `prefixLen` in einem Container (A §3.1), Aufwand O(Kinder).
 * `first_fit` = erste Lücke; `best_fit` = kleinste passende Lücke (weniger Fragmentierung).
 * Liefert höchstens `count` Blöcke (weniger, wenn der Container erschöpft ist).
 *
 * „Lücke“ bei `best_fit` = maximaler freier CIDR-Block ({@link findFreeBlocks}); vergeben wird
 * aus dem kleinsten passenden Block (bei Gleichstand dem niedrigsten), jeweils von vorn.
 * Ergebnis bei `first_fit` aufsteigend, bei `best_fit` in Vergabereihenfolge.
 * Ist `prefixLen` kürzer als der Container, passt nichts (leere Liste).
 */
export function nextFreePrefixes(
  container: IpPrefix,
  children: readonly IpRange[],
  prefixLen: number,
  count: number,
  strategy: FreeBlockStrategy = 'first_fit',
): IpPrefix[] {
  assertPrefix(container);
  assertPrefixLen(container.family, prefixLen);
  if (count <= 0 || prefixLen < container.prefixLen) return [];
  const { family } = container;
  const size = 1n << BigInt(bitLength(family) - prefixLen);
  const result: IpPrefix[] = [];

  const take = (gap: IpRange): void => {
    let candidate = alignUp(family, gap.start, prefixLen);
    while (candidate !== null && result.length < count && candidate + size - 1n <= gap.end) {
      result.push({ family, start: candidate, end: candidate + size - 1n, prefixLen });
      candidate = candidate + size > maxValue(family) ? null : candidate + size;
    }
  };

  if (strategy === 'best_fit') {
    const blocks = findFreeBlocks(container, children)
      .filter((b) => b.prefixLen <= prefixLen)
      .sort((a, b) => b.prefixLen - a.prefixLen || compareBigint(a.start, b.start));
    for (const block of blocks) {
      if (result.length >= count) break;
      take(block);
    }
    return result;
  }

  for (const gap of freeRanges(container, children)) {
    if (result.length >= count) break;
    take(gap);
  }
  return result;
}

/**
 * Nächste freie Adressen eines Netzes (A §3.2): nutzbarer Bereich minus belegte Adressen
 * minus gesperrte Bereiche (DHCP-Bereiche). Aufwand O(belegte Adressen).
 * @param occupied belegte Adressen des Netzes (beliebige Reihenfolge)
 * @param blocked  Bereiche, die übersprungen werden
 */
export function nextFreeAddresses(
  network: IpPrefix,
  occupied: readonly bigint[],
  blocked: readonly IpRange[],
  count: number,
): IpAddress[] {
  const usable = usableRange(network);
  if (count <= 0) return [];
  const { family } = network;

  // Belegte Adressen aufsteigend; vorsortierte Eingaben (Index `(prefix_id, address)`) bleiben O(n).
  const points = isSorted(occupied) ? occupied : [...occupied].sort(compareBigint);
  const ranges = normalizeRanges(usable, blocked);

  const result: IpAddress[] = [];
  let cursor = usable.start;
  let pi = 0;
  let ri = 0;
  while (cursor <= usable.end && result.length < count) {
    while (pi < points.length && points[pi]! < cursor) pi++;
    while (ri < ranges.length && ranges[ri]!.end < cursor) ri++;
    const range = ranges[ri];
    if (range && range.start <= cursor) {
      cursor = range.end + 1n;
      continue;
    }
    if (pi < points.length && points[pi] === cursor) {
      cursor++;
      continue;
    }
    // Freier Abschnitt bis zur nächsten Belegung: in einem Zug übernehmen.
    let limit = usable.end;
    if (pi < points.length && points[pi]! - 1n < limit) limit = points[pi]! - 1n;
    if (range && range.start - 1n < limit) limit = range.start - 1n;
    while (cursor <= limit && result.length < count) {
      result.push({ family, value: cursor });
      cursor++;
    }
  }
  return result;
}

function isSorted(values: readonly bigint[]): boolean {
  for (let i = 1; i < values.length; i++) if (values[i - 1]! > values[i]!) return false;
  return true;
}

// --- Suche ----------------------------------------------------------------------------

/** Ganzzahl ohne Vorzeichen bis 15 Stellen (VLAN-ID, Kundennummer); sicher als `number`. */
const NUMBER_INPUT = /^\d{1,15}$/;

/**
 * Klassifiziert eine Sucheingabe: IP-Adresse, CIDR, Zahl (VLAN-ID/Kundennummer), MAC, sonst Text.
 * Reihenfolge: Adresse → CIDR (auch mit Host-Bits, z. B. `10.0.0.1/24` → `10.0.0.0/24`) →
 * Zahl → MAC → Text. Eine reine Ziffernfolge ist immer eine Zahl, auch wenn sie als MAC
 * ohne Trennzeichen lesbar wäre.
 */
export function classifySearchInput(text: string): SearchInputKind {
  const input = text.trim();
  if (input === '') return { kind: 'text', text: input };

  const address = tryParseAddress(input);
  if (address) return { kind: 'address', address };

  if (input.includes('/')) {
    const prefix = tryParsePrefix(input) ?? tryParseInterfacePrefix(input);
    if (prefix) return { kind: 'prefix', prefix };
  }

  if (NUMBER_INPUT.test(input)) return { kind: 'number', value: Number(input) };

  const mac = normalizeMac(input);
  if (mac) return { kind: 'mac', mac };

  return { kind: 'text', text: input };
}

function tryParseInterfacePrefix(input: string): IpPrefix | null {
  try {
    return parseInterface(input).prefix;
  } catch {
    return null;
  }
}
