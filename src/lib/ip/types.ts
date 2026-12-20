/**
 * Typen der IP-Bibliothek (Vertrag, AP-00). Reine Mathematik auf `bigint` – keine
 * Server-, Node- oder React-Abhängigkeiten; läuft unverändert in Browser und Server.
 *
 * Wertebereich: IPv4 0 … 2^32-1, IPv6 0 … 2^128-1. `family` gehört immer dazu, damit
 * `4.0.0.0` nie mit `::400:0` verwechselt wird (A §1.1).
 */
export type IpFamily = 4 | 6;

export interface IpAddress {
  readonly family: IpFamily;
  readonly value: bigint;
}

/** Geschlossener Bereich [start, end]. */
export interface IpRange {
  readonly family: IpFamily;
  readonly start: bigint;
  readonly end: bigint;
}

/** CIDR-Block; `start` hat keine Host-Bits, `end` ist die letzte Adresse des Blocks. */
export interface IpPrefix extends IpRange {
  readonly prefixLen: number;
}

export type IpParseErrorCode =
  | 'empty'
  | 'invalid_address'
  | 'invalid_prefix_length'
  | 'host_bits_set'
  | 'zone_id_not_allowed'
  | 'ipv4_mapped_not_allowed'
  | 'family_mismatch';

export class IpParseError extends Error {
  readonly code: IpParseErrorCode;
  readonly input: string;

  constructor(code: IpParseErrorCode, input: string) {
    super(`Ungültige IP-Eingabe (${code}): ${input}`);
    this.name = 'IpParseError';
    this.code = code;
    this.input = input;
  }
}

export type FreeBlockStrategy = 'first_fit' | 'best_fit';

/** Klassifikation einer Sucheingabe (A §3.5). */
export type SearchInputKind =
  | { kind: 'address'; address: IpAddress }
  | { kind: 'prefix'; prefix: IpPrefix }
  | { kind: 'number'; value: number }
  | { kind: 'mac'; mac: string }
  | { kind: 'text'; text: string };
