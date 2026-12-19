/**
 * Transfernetze (Plan B §2.3) – reine Hilfsfunktionen ohne DB.
 */
import { formatAddress, parsePrefix } from '@/lib/ip/core';
import type { IpFamily, IpPrefix } from '@/lib/ip/types';

/** Zulässige Vergabelängen je Familie (Vertrag `createVpnPoolInputSchema`). */
export const ALLOWED_ALLOC_PREFIX_LENS: Readonly<Record<IpFamily, readonly number[]>> = {
  4: [30, 31],
  6: [64, 126, 127],
};

export function isAllowedAllocPrefixLen(family: IpFamily, prefixLen: number): boolean {
  return ALLOWED_ALLOC_PREFIX_LENS[family].includes(prefixLen);
}

/**
 * Tunnel-Adressen eines Transfernetzes: Seite a = erste, Seite b = zweite nutzbare Adresse.
 * IPv4 /31 und IPv6 /127 sind vollständig nutzbar (RFC 3021/6164); sonst entfällt die
 * Netzadresse (IPv4) bzw. die Subnet-Router-Anycast-Adresse (IPv6).
 */
export function tunnelAddresses(prefix: IpPrefix): { a: string; b: string } | null {
  const bits = prefix.family === 4 ? 32 : 128;
  const size = 1n << BigInt(bits - prefix.prefixLen);
  const pointToPoint = prefix.prefixLen >= bits - 1;
  if (size < 2n) return null;
  const first = pointToPoint ? prefix.start : prefix.start + 1n;
  const second = first + 1n;
  // IPv4 ≤ /30: die zweite Adresse darf nicht die Broadcastadresse sein.
  if (!pointToPoint && prefix.family === 4 && second >= prefix.end) return null;
  if (second > prefix.end) return null;
  return {
    a: formatAddress({ family: prefix.family, value: first }),
    b: formatAddress({ family: prefix.family, value: second }),
  };
}

export function tunnelAddressesForCidr(cidr: string): { a: string; b: string } | null {
  return tunnelAddresses(parsePrefix(cidr));
}
