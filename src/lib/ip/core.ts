/**
 * Grundfunktionen der IP-Bibliothek: Parsen, Formatieren, bigint ↔ BINARY(16), Masken,
 * Enthaltensein, Kandidaten-Vorfahren.
 *
 * Grundfassung aus AP-00, von AP-01 gehärtet (eigener IPv6-Parser, strikte Eingaben) und mit
 * Property-Tests abgesichert (`core.property.test.ts`). Die Signaturen bleiben stabil.
 */
import ipaddr from 'ipaddr.js';
import { type IpAddress, type IpFamily, IpParseError, type IpPrefix, type IpRange } from './types';

const V4_BITS = 32;
const V6_BITS = 128;
const V4_MAX = (1n << 32n) - 1n;
const V6_MAX = (1n << 128n) - 1n;

export function bitLength(family: IpFamily): 32 | 128 {
  return family === 4 ? V4_BITS : V6_BITS;
}

/** Größte Adresse der Familie. */
export function maxValue(family: IpFamily): bigint {
  return family === 4 ? V4_MAX : V6_MAX;
}

// --- Parsen ---------------------------------------------------------------------------

/** Längste gültige Textform: IPv6 mit eingebetteter IPv4-Adresse (45 Zeichen). */
const MAX_ADDRESS_TEXT = 45;
const HEX_GROUP = /^[0-9a-f]{1,4}$/i;

/**
 * Strikt (A §1.1): keine IPv4-Kurz-/Oktalformen, keine Zone-IDs, keine IPv4-mapped-IPv6-Adressen.
 * Führende und folgende Leerzeichen werden ignoriert, innere nicht.
 * @throws IpParseError
 */
export function parseAddress(text: string): IpAddress {
  const input = text.trim();
  if (input === '') throw new IpParseError('empty', text);
  if (input.includes('%')) throw new IpParseError('zone_id_not_allowed', text);
  if (input.length > MAX_ADDRESS_TEXT) throw new IpParseError('invalid_address', text);

  if (!input.includes(':')) {
    const value = parseIpv4(input);
    if (value === null) throw new IpParseError('invalid_address', text);
    return { family: 4, value };
  }
  const value = parseIpv6(input);
  if (value === null) throw new IpParseError('invalid_address', text);
  if (value >> 32n === 0xffffn) throw new IpParseError('ipv4_mapped_not_allowed', text);
  return { family: 6, value };
}

/** Gepunktete Viererform, jede Zahl dezimal ohne führende Null (`010.1.2.3` ist ein Fehler). */
function parseIpv4(input: string): bigint | null {
  if (!ipaddr.IPv4.isValidFourPartDecimal(input)) return null;
  return bytesToBigInt(ipaddr.IPv4.parse(input).toByteArray());
}

/**
 * IPv6 nach RFC 4291 §2.2: 8 Gruppen à 1–4 Hex-Ziffern, höchstens ein `::` (eine oder mehrere
 * Nullgruppen), optional eine eingebettete IPv4-Adresse als letzte 32 Bit.
 * Eigener Parser statt `ipaddr.IPv6.parse`, weil ipaddr.js `::a.b.c.d` als IPv4-mapped liest
 * und in eingebetteten IPv4-Adressen führende Nullen zulässt.
 */
function parseIpv6(input: string): bigint | null {
  const compress = input.indexOf('::');
  if (compress !== input.lastIndexOf('::')) return null;
  const splitGroups = (part: string): string[] => (part === '' ? [] : part.split(':'));
  const head = compress < 0 ? splitGroups(input) : splitGroups(input.slice(0, compress));
  const tail = compress < 0 ? [] : splitGroups(input.slice(compress + 2));

  // Eingebettete IPv4-Adresse nur als allerletztes Element.
  const last = compress < 0 ? head : tail;
  let embedded: bigint | null = null;
  if (last.length > 0 && last[last.length - 1]!.includes('.')) {
    embedded = parseIpv4(last.pop()!);
    if (embedded === null) return null;
  }
  const groups = [...head, ...tail];
  if (!groups.every((g) => HEX_GROUP.test(g))) return null;

  const total = groups.length + (embedded === null ? 0 : 2);
  if (compress < 0 ? total !== 8 : total > 7) return null;

  const toValue = (parts: string[]): bigint =>
    parts.reduce((acc, g) => (acc << 16n) | BigInt(Number.parseInt(g, 16)), 0n);
  // Kopfgruppen stehen ganz links, Schwanzgruppen (und IPv4) ganz rechts; dazwischen Nullen.
  const embeddedBits = embedded === null ? 0n : 32n;
  return (
    (toValue(head) << BigInt(128 - 16 * head.length)) |
    (toValue(tail) << embeddedBits) |
    (embedded ?? 0n)
  );
}

export function tryParseAddress(text: string): IpAddress | null {
  try {
    return parseAddress(text);
  } catch {
    return null;
  }
}

function parsePrefixLength(text: string, family: IpFamily, original: string): number {
  if (!/^(0|[1-9]\d{0,2})$/.test(text)) throw new IpParseError('invalid_prefix_length', original);
  const len = Number(text);
  if (len > bitLength(family)) throw new IpParseError('invalid_prefix_length', original);
  return len;
}

/**
 * CIDR in strikter Form: Host-Bits müssen 0 sein (`10.0.0.1/24` ist ein Fehler).
 * @throws IpParseError
 */
export function parsePrefix(text: string): IpPrefix {
  const { address, prefix } = parseInterface(text);
  if (address.value !== prefix.start) throw new IpParseError('host_bits_set', text);
  return prefix;
}

export function tryParsePrefix(text: string): IpPrefix | null {
  try {
    return parsePrefix(text);
  } catch {
    return null;
  }
}

/**
 * Adresse mit Präfixlänge, Host-Bits erlaubt (`10.0.0.1/24` → Adresse .1 im Netz 10.0.0.0/24).
 * @throws IpParseError
 */
export function parseInterface(text: string): { address: IpAddress; prefix: IpPrefix } {
  const input = text.trim();
  if (/\s/.test(input)) throw new IpParseError('invalid_address', text);
  const slash = input.indexOf('/');
  if (slash < 0) throw new IpParseError('invalid_prefix_length', text);
  const address = parseAddress(input.slice(0, slash));
  const prefixLen = parsePrefixLength(input.slice(slash + 1), address.family, text);
  return { address, prefix: makePrefix(address.family, address.value, prefixLen) };
}

// --- Formatieren ----------------------------------------------------------------------

/** Kanonische Ausgabe: IPv4 gepunktet, IPv6 nach RFC 5952. */
export function formatAddress(address: IpAddress): string {
  assertInRange(address.family, address.value);
  if (address.family === 4) {
    const v = address.value;
    return [v >> 24n, (v >> 16n) & 0xffn, (v >> 8n) & 0xffn, v & 0xffn].join('.');
  }
  const groups: number[] = [];
  for (let i = 7; i >= 0; i--) {
    groups.push(Number((address.value >> BigInt(i * 16)) & 0xffffn));
  }
  // Längste Folge von Null-Gruppen (mind. 2, bei Gleichstand die erste) wird zu "::".
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8;) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestLen < 2) return hex.join(':');
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLen).join(':')}`;
}

export function formatPrefix(prefix: IpPrefix): string {
  return `${formatAddress({ family: prefix.family, value: prefix.start })}/${prefix.prefixLen}`;
}

/** Netzmaske als Text; für IPv4 gepunktet (`255.255.255.0`), für IPv6 als Adresse. */
export function formatNetmask(family: IpFamily, prefixLen: number): string {
  return formatAddress({ family, value: prefixMask(family, prefixLen) });
}

// --- bigint ↔ BINARY(16) --------------------------------------------------------------

/** 16 Byte, Big Endian; IPv4 links mit Nullen aufgefüllt (DB-Format, A §1.1). */
export function toBytes(family: IpFamily, value: bigint): Uint8Array {
  assertInRange(family, value);
  const bytes = new Uint8Array(16);
  let rest = value;
  for (let i = 15; i >= 0; i--) {
    bytes[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return bytes;
}

/** Umkehrung von {@link toBytes}; akzeptiert `Buffer`/`Uint8Array` mit 16 Byte. */
export function fromBytes(family: IpFamily, bytes: Uint8Array): bigint {
  if (bytes.length !== 16) throw new RangeError(`Erwartet 16 Byte, erhalten ${bytes.length}`);
  const value = bytesToBigInt(bytes);
  assertInRange(family, value);
  return value;
}

function bytesToBigInt(bytes: ArrayLike<number>): bigint {
  let value = 0n;
  for (let i = 0; i < bytes.length; i++) value = (value << 8n) | BigInt(bytes[i]!);
  return value;
}

function assertInRange(family: IpFamily, value: bigint): void {
  if (value < 0n || value > maxValue(family)) {
    throw new RangeError(`Wert außerhalb des IPv${family}-Adressraums`);
  }
}

// --- Masken und Blöcke ----------------------------------------------------------------

function assertPrefixLen(family: IpFamily, prefixLen: number): void {
  if (!Number.isInteger(prefixLen) || prefixLen < 0 || prefixLen > bitLength(family)) {
    throw new RangeError(`Ungültige Präfixlänge /${prefixLen} für IPv${family}`);
  }
}

/** Maske mit `prefixLen` gesetzten führenden Bits. */
export function prefixMask(family: IpFamily, prefixLen: number): bigint {
  assertPrefixLen(family, prefixLen);
  return maxValue(family) ^ hostMask(family, prefixLen);
}

/** Maske der Host-Bits. */
export function hostMask(family: IpFamily, prefixLen: number): bigint {
  assertPrefixLen(family, prefixLen);
  return (1n << BigInt(bitLength(family) - prefixLen)) - 1n;
}

/** Block der Länge `prefixLen`, der `value` enthält (Host-Bits werden verworfen). */
export function makePrefix(family: IpFamily, value: bigint, prefixLen: number): IpPrefix {
  assertInRange(family, value);
  const host = hostMask(family, prefixLen);
  const start = value & ~host & maxValue(family);
  return { family, start, end: start | host, prefixLen };
}

/** Anzahl der Adressen im Bereich. */
export function rangeSize(range: IpRange): bigint {
  return range.end - range.start + 1n;
}

export function isAligned(family: IpFamily, value: bigint, prefixLen: number): boolean {
  return (value & hostMask(family, prefixLen)) === 0n;
}

// --- Vergleiche -----------------------------------------------------------------------

export function containsAddress(range: IpRange, address: IpAddress): boolean {
  return (
    range.family === address.family && range.start <= address.value && address.value <= range.end
  );
}

/** `outer` enthält `inner` vollständig (gleicher Bereich zählt als enthalten). */
export function containsRange(outer: IpRange, inner: IpRange): boolean {
  return outer.family === inner.family && outer.start <= inner.start && inner.end <= outer.end;
}

export function overlaps(a: IpRange, b: IpRange): boolean {
  return a.family === b.family && a.start <= b.end && b.start <= a.end;
}

/** Sortierung: Familie, Start, dann kürzere Präfixlänge (Eltern vor Kindern). */
export function comparePrefixes(a: IpPrefix, b: IpPrefix): number {
  if (a.family !== b.family) return a.family - b.family;
  if (a.start !== b.start) return a.start < b.start ? -1 : 1;
  return a.prefixLen - b.prefixLen;
}

export function compareAddresses(a: IpAddress, b: IpAddress): number {
  if (a.family !== b.family) return a.family - b.family;
  return a.value === b.value ? 0 : a.value < b.value ? -1 : 1;
}

// --- Kandidatenverfahren (A §1.3) -----------------------------------------------------

/**
 * Alle möglichen Vorfahren eines Prefix: je kürzerer Länge genau einer,
 * absteigend nach Länge (nächster Vorfahr zuerst). Grundlage der Elternsuche per Punktabfrage.
 */
export function candidateAncestors(prefix: IpPrefix): IpPrefix[] {
  const result: IpPrefix[] = [];
  for (let len = prefix.prefixLen - 1; len >= 0; len--) {
    result.push(makePrefix(prefix.family, prefix.start, len));
  }
  return result;
}

/** Alle Blöcke, die eine Adresse enthalten können (Länge max … 0, absteigend). */
export function containingPrefixes(address: IpAddress): IpPrefix[] {
  const result: IpPrefix[] = [];
  for (let len = bitLength(address.family); len >= 0; len--) {
    result.push(makePrefix(address.family, address.value, len));
  }
  return result;
}
