/**
 * Algorithmischer Teil der IP-Bibliothek – in AP-00 nur als Vertrag (Signaturen + Semantik),
 * Implementierung und Property-Tests liefert AP-01.
 */
import type {
  FreeBlockStrategy,
  IpAddress,
  IpFamily,
  IpPrefix,
  IpRange,
  SearchInputKind,
} from './types';

const notImplemented = (name: string): never => {
  throw new Error(`not implemented: AP-01 (lib/ip.${name})`);
};

/**
 * Nutzbarer Adressbereich eines Netzes (A §3.2):
 * IPv4 bis /30 ohne Netz- und Broadcastadresse; /31 und /32 vollständig;
 * IPv6 ab `::1` (Subnet-Router-Anycast ausgespart); /127 und /128 vollständig.
 */
export function usableRange(_network: IpPrefix): IpRange {
  return notImplemented('usableRange');
}

/** Anzahl nutzbarer Adressen ({@link usableRange}). */
export function usableSize(_network: IpPrefix): bigint {
  return notImplemented('usableSize');
}

/**
 * Netz-/Broadcastadresse (IPv4 außer /31, /32) bzw. Subnet-Router-Anycast (IPv6 außer /127, /128) –
 * solche Adressen sind weder als Host noch als Gateway zulässig.
 */
export function isReservedHostAddress(_network: IpPrefix, _address: IpAddress): boolean {
  return notImplemented('isReservedHostAddress');
}

/** Nächster auf `prefixLen` ausgerichteter Wert ≥ `value`; `null` bei Überlauf. */
export function alignUp(_family: IpFamily, _value: bigint, _prefixLen: number): bigint | null {
  return notImplemented('alignUp');
}

/**
 * Freie Blöcke eines Containers als minimale Liste maximaler CIDR-Blöcke, aufsteigend.
 * @param children direkte Kinder (beliebige Reihenfolge, disjunkt, innerhalb des Containers)
 */
export function findFreeBlocks(_container: IpPrefix, _children: readonly IpRange[]): IpPrefix[] {
  return notImplemented('findFreeBlocks');
}

/**
 * Nächste freie Netze der Länge `prefixLen` in einem Container (A §3.1), Aufwand O(Kinder).
 * `first_fit` = erste Lücke; `best_fit` = kleinste passende Lücke (weniger Fragmentierung).
 * Liefert höchstens `count` Blöcke (weniger, wenn der Container erschöpft ist).
 */
export function nextFreePrefixes(
  _container: IpPrefix,
  _children: readonly IpRange[],
  _prefixLen: number,
  _count: number,
  _strategy?: FreeBlockStrategy,
): IpPrefix[] {
  return notImplemented('nextFreePrefixes');
}

/**
 * Teilt einen Block in gleich große Kinder der Länge `newPrefixLen` (A §3.3).
 * @throws RangeError wenn `newPrefixLen` ≤ aktueller Länge oder mehr als `limit` Kinder entstünden
 */
export function splitPrefix(_prefix: IpPrefix, _newPrefixLen: number, _limit?: number): IpPrefix[] {
  return notImplemented('splitPrefix');
}

/** Zerlegt einen beliebigen Bereich in die minimale Liste von CIDR-Blöcken. */
export function rangeToPrefixes(_range: IpRange): IpPrefix[] {
  return notImplemented('rangeToPrefixes');
}

/**
 * Freie Abschnitte innerhalb von `range`, wenn `occupied` (Einzeladressen als Bereich mit
 * start = end, DHCP-Bereiche …) abgezogen wird. Eingabe unsortiert erlaubt, Ausgabe aufsteigend.
 * Grundlage der Zeilen „frei: .10–.49 (40)“ in der Adresstabelle.
 */
export function freeRanges(_range: IpRange, _occupied: readonly IpRange[]): IpRange[] {
  return notImplemented('freeRanges');
}

/**
 * Nächste freie Adressen eines Netzes (A §3.2): nutzbarer Bereich minus belegte Adressen
 * minus gesperrte Bereiche (DHCP-Bereiche). Aufwand O(belegte Adressen).
 * @param occupied belegte Adressen des Netzes (beliebige Reihenfolge)
 * @param blocked  Bereiche, die übersprungen werden
 */
export function nextFreeAddresses(
  _network: IpPrefix,
  _occupied: readonly bigint[],
  _blocked: readonly IpRange[],
  _count: number,
): IpAddress[] {
  return notImplemented('nextFreeAddresses');
}

/** Klassifiziert eine Sucheingabe: IP-Adresse, CIDR, Zahl (VLAN-ID/Kundennummer), MAC, sonst Text. */
export function classifySearchInput(_text: string): SearchInputKind {
  return notImplemented('classifySearchInput');
}
