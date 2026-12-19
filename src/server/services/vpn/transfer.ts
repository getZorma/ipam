/**
 * Transfernetze (Plan B §2.3) – reine Hilfsfunktionen ohne DB.
 */
import { usableRange } from '@/lib/ip/algorithms';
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
 * Tunnel-Adressen eines Transfernetzes: Seite a = erste, Seite b = zweite nutzbare Adresse
 * ({@link usableRange} aus AP-01: IPv4 /31 und IPv6 /127 vollständig nutzbar, sonst ohne
 * Netz-/Broadcast- bzw. Subnet-Router-Anycast-Adresse). `null`, wenn es keine zwei gibt.
 */
export function tunnelAddresses(prefix: IpPrefix): { a: string; b: string } | null {
  const usable = usableRange(prefix);
  if (usable.end - usable.start < 1n) return null;
  return {
    a: formatAddress({ family: prefix.family, value: usable.start }),
    b: formatAddress({ family: prefix.family, value: usable.start + 1n }),
  };
}

export function tunnelAddressesForCidr(cidr: string): { a: string; b: string } | null {
  return tunnelAddresses(parsePrefix(cidr));
}
