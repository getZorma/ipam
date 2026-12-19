/**
 * Eingabeprüfung für IP-Adressen und CIDR im Browser – dieselbe Strenge wie am Server
 * (`@/lib/ip`, Plan A §1.1): keine Kurz-/Oktalformen, keine Zone-IDs, keine IPv4-mapped-Adressen,
 * keine gesetzten Host-Bits. Rein (ohne React), damit auch Formular-Schemata sie nutzen können.
 */
import {
  type IpAddress,
  IpParseError,
  type IpPrefix,
  formatAddress,
  formatPrefix,
  parseAddress,
  parsePrefix,
} from '@/lib/ip';

export type IpFamilyConstraint = 4 | 6 | 'any';

/** Schlüssel in `common.validation`. */
export type IpValidationCode =
  | 'invalid_ip_address'
  | 'invalid_ipv4_address'
  | 'invalid_ipv6_address'
  | 'invalid_cidr'
  | 'invalid_ipv4_cidr'
  | 'invalid_ipv6_cidr'
  | 'invalid_prefix_length'
  | 'host_bits_set'
  | 'prefix_length_range';

export type IpValidation<T> =
  | { ok: true; /** `null` bei leerer Eingabe. */ value: T | null; canonical: string }
  | { ok: false; code: IpValidationCode; values?: { min: number; max: number } };

export function validateIpAddress(
  text: string,
  family: IpFamilyConstraint = 'any',
): IpValidation<IpAddress> {
  if (text.trim() === '') return { ok: true, value: null, canonical: '' };
  const wrong: IpValidationCode =
    family === 4
      ? 'invalid_ipv4_address'
      : family === 6
        ? 'invalid_ipv6_address'
        : 'invalid_ip_address';
  let parsed: IpAddress;
  try {
    parsed = parseAddress(text);
  } catch {
    return { ok: false, code: wrong };
  }
  if (family !== 'any' && parsed.family !== family) return { ok: false, code: wrong };
  return { ok: true, value: parsed, canonical: formatAddress(parsed) };
}

export interface CidrConstraints {
  family?: IpFamilyConstraint;
  /** Kleinste/größte erlaubte Präfixlänge (einschließlich). */
  minPrefixLen?: number;
  maxPrefixLen?: number;
}

export function validateCidr(
  text: string,
  constraints: CidrConstraints = {},
): IpValidation<IpPrefix> {
  const { family = 'any', minPrefixLen, maxPrefixLen } = constraints;
  if (text.trim() === '') return { ok: true, value: null, canonical: '' };
  const wrong: IpValidationCode =
    family === 4 ? 'invalid_ipv4_cidr' : family === 6 ? 'invalid_ipv6_cidr' : 'invalid_cidr';
  let parsed: IpPrefix;
  try {
    parsed = parsePrefix(text);
  } catch (error) {
    if (error instanceof IpParseError) {
      if (error.code === 'host_bits_set') return { ok: false, code: 'host_bits_set' };
      if (error.code === 'invalid_prefix_length')
        return { ok: false, code: 'invalid_prefix_length' };
    }
    return { ok: false, code: wrong };
  }
  if (family !== 'any' && parsed.family !== family) return { ok: false, code: wrong };
  const min = minPrefixLen ?? 0;
  const max = maxPrefixLen ?? (parsed.family === 4 ? 32 : 128);
  if (parsed.prefixLen < min || parsed.prefixLen > max) {
    return { ok: false, code: 'prefix_length_range', values: { min, max } };
  }
  return { ok: true, value: parsed, canonical: formatPrefix(parsed) };
}
