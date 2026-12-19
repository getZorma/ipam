/**
 * Datenmodell der IPv4-Rasteransicht: Aus den Zeilen der Tabellenansicht (belegt, frei,
 * DHCP-Band) und dem CIDR des Netzes entsteht je Adresse eine Zelle. Reine Funktion – gut testbar.
 */
import { formatAddress, parseAddress, parsePrefix } from '@/lib/ip';
import type { AddressStatus } from '@/server/contracts/enums';
import type { AnyAddressDto, AnyAddressView } from './types';

/** Rasteransicht nur für IPv4 bis /22 (höchstens 1024 Adressen). */
export const GRID_MAX_ADDRESSES = 1024;

export type GridCell =
  | { kind: 'address'; ip: string; address: AnyAddressDto; status: AddressStatus }
  | { kind: 'free'; ip: string; rangeStart: string }
  | { kind: 'dhcp'; ip: string; description: string | null }
  | { kind: 'unusable'; ip: string }
  /** Liegt außerhalb der geladenen Zeilen (Seite abgeschnitten). */
  | { kind: 'unknown'; ip: string };

export function gridSupported(cidr: string): boolean {
  try {
    const prefix = parsePrefix(cidr);
    return prefix.family === 4 && prefix.prefixLen >= 22;
  } catch {
    return false;
  }
}

const ip4 = (value: bigint) => formatAddress({ family: 4, value });

export function buildGrid(cidr: string, view: AnyAddressView): GridCell[] {
  const prefix = parsePrefix(cidr);
  if (prefix.family !== 4 || prefix.prefixLen < 22) return [];
  const cells = new Map<bigint, GridCell>();

  for (const row of view.rows) {
    if (row.type === 'address') {
      const value = parseAddress(row.address.address).value;
      cells.set(value, {
        kind: 'address',
        ip: row.address.address,
        address: row.address,
        status: row.address.status,
      });
    } else {
      const start = parseAddress(row.start).value;
      const end = parseAddress(row.end).value;
      for (let value = start; value <= end; value++) {
        cells.set(
          value,
          row.type === 'free'
            ? { kind: 'free', ip: ip4(value), rangeStart: row.start }
            : { kind: 'dhcp', ip: ip4(value), description: row.description },
        );
      }
    }
  }

  const result: GridCell[] = [];
  for (let value = prefix.start; value <= prefix.end; value++) {
    const hostReserved = prefix.prefixLen < 31 && (value === prefix.start || value === prefix.end);
    result.push(
      cells.get(value) ??
        (hostReserved ? { kind: 'unusable', ip: ip4(value) } : { kind: 'unknown', ip: ip4(value) }),
    );
  }
  return result;
}
