import { describe, expect, it } from 'vitest';
import { parsePrefix } from '@/lib/ip';
import {
  type RoutedEntry,
  type TunnelEdge,
  findConflicts,
  newConflicts,
  reduceSitePrefixes,
} from './overlap';
import { tunnelAddressesForCidr } from './transfer';

let nextId = 1;
function sitePrefix(siteId: number, cidr: string): RoutedEntry {
  const p = parsePrefix(cidr);
  return {
    siteId,
    family: p.family,
    start: p.start,
    end: p.end,
    cidr,
    prefixId: nextId++,
    routeId: null,
    tunnelId: null,
    nat: false,
    source: 'site_prefix',
  };
}
function route(siteId: number, tunnelId: number, cidr: string, nat = false): RoutedEntry {
  const p = parsePrefix(cidr);
  return {
    siteId,
    family: p.family,
    start: p.start,
    end: p.end,
    cidr,
    prefixId: null,
    routeId: nextId++,
    tunnelId,
    nat,
    source: 'route',
  };
}
const tunnel = (
  id: number,
  siteAId: number,
  siteBId: number,
  extra: Partial<TunnelEdge> = {},
): TunnelEdge => ({ id, siteAId, siteBId, transit: false, status: 'active', ...extra });

describe('reduceSitePrefixes', () => {
  it('behält nur maximale Standort-Prefixe, Routen bleiben', () => {
    const reduced = reduceSitePrefixes([
      sitePrefix(1, '10.1.1.0/24'),
      sitePrefix(1, '10.1.0.0/16'),
      sitePrefix(1, '10.2.0.0/16'),
      route(1, 9, '10.1.5.0/24'),
    ]);
    expect(reduced.map((e) => e.cidr)).toEqual(['10.1.0.0/16', '10.2.0.0/16', '10.1.5.0/24']);
  });
});

describe('findConflicts – direkt', () => {
  it('erkennt Überschneidung Standort A gegen B inkl. Custom-Route', () => {
    const conflicts = findConflicts(
      [tunnel(1, 1, 2)],
      [sitePrefix(1, '10.1.0.0/16'), sitePrefix(2, '10.2.0.0/16'), route(2, 1, '10.1.8.0/24')],
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      kind: 'direct',
      tunnelIds: [1],
      siteAId: 1,
      siteBId: 2,
      overridden: false,
    });
    expect([conflicts[0]!.a.cidr, conflicts[0]!.b.cidr]).toEqual(['10.1.0.0/16', '10.1.8.0/24']);
  });

  it('meldet keine Überschneidung bei disjunkten Netzen oder fremder Familie', () => {
    expect(
      findConflicts(
        [tunnel(1, 1, 2)],
        [
          sitePrefix(1, '10.1.0.0/16'),
          sitePrefix(2, '10.2.0.0/16'),
          route(2, 1, '2001:db8::/32'),
          sitePrefix(1, '2001:db9::/32'),
        ],
      ),
    ).toEqual([]);
  });

  it('ignoriert Standorte ohne Tunnel und Tunnel mit Status disabled/decommissioned', () => {
    const entries = [sitePrefix(1, '192.168.0.0/24'), route(2, 1, '192.168.0.0/24')];
    expect(findConflicts([tunnel(1, 1, 2, { status: 'disabled' })], entries)).toEqual([]);
    expect(findConflicts([tunnel(1, 1, 2, { status: 'decommissioned' })], entries)).toEqual([]);
    expect(findConflicts([tunnel(1, 1, 2, { status: 'planned' })], entries)).toHaveLength(1);
  });

  it('nat = true kennzeichnet die Überschneidung als überschrieben', () => {
    const conflicts = findConflicts(
      [tunnel(1, 1, 2)],
      [sitePrefix(1, '192.168.0.0/24'), route(2, 1, '192.168.0.0/24', true)],
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.overridden).toBe(true);
  });

  it('Routen eines nicht relevanten Tunnels zählen nicht', () => {
    const conflicts = findConflicts(
      [tunnel(1, 1, 2), tunnel(2, 2, 3, { status: 'disabled' })],
      [sitePrefix(1, '192.168.0.0/24'), route(2, 2, '192.168.0.0/24')],
    );
    expect(conflicts).toEqual([]);
  });
});

describe('findConflicts – transitiv', () => {
  const entries = () => [
    sitePrefix(1, '10.1.0.0/16'),
    sitePrefix(2, '10.2.0.0/16'),
    route(3, 2, '10.1.4.0/24'),
  ];

  it('verbindet Standorte über Transit-Tunnel (A–B–C)', () => {
    const conflicts = findConflicts(
      [tunnel(1, 1, 2, { transit: true }), tunnel(2, 2, 3, { transit: true })],
      entries(),
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      kind: 'transitive',
      siteAId: 1,
      siteBId: 3,
      tunnelIds: [1, 2],
    });
  });

  it('ohne Transit gibt es keine transitive Verbindung', () => {
    expect(findConflicts([tunnel(1, 1, 2, { transit: true }), tunnel(2, 2, 3)], entries())).toEqual(
      [],
    );
  });

  it('direkt verbundene Paare werden nur als direkt gemeldet', () => {
    const conflicts = findConflicts(
      [
        tunnel(1, 1, 2, { transit: true }),
        tunnel(2, 2, 3, { transit: true }),
        tunnel(3, 1, 3, { transit: true }),
      ],
      entries(),
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ kind: 'direct', tunnelIds: [3] });
  });

  it('newConflicts liefert nur die durch eine Änderung hinzukommenden Konflikte', () => {
    const before = findConflicts([tunnel(1, 1, 2, { transit: true })], entries());
    const after = findConflicts(
      [tunnel(1, 1, 2, { transit: true }), tunnel(2, 2, 3, { transit: true })],
      entries(),
    );
    expect(before).toEqual([]);
    expect(newConflicts(before, after)).toHaveLength(1);
    expect(newConflicts(after, after)).toEqual([]);
  });
});

describe('tunnelAddresses', () => {
  it('Seite a = erste, Seite b = zweite nutzbare Adresse', () => {
    expect(tunnelAddressesForCidr('10.255.0.0/31')).toEqual({ a: '10.255.0.0', b: '10.255.0.1' });
    expect(tunnelAddressesForCidr('10.255.0.4/30')).toEqual({ a: '10.255.0.5', b: '10.255.0.6' });
    expect(tunnelAddressesForCidr('2001:db8::/127')).toEqual({ a: '2001:db8::', b: '2001:db8::1' });
    expect(tunnelAddressesForCidr('2001:db8:1::/64')).toEqual({
      a: '2001:db8:1::1',
      b: '2001:db8:1::2',
    });
    expect(tunnelAddressesForCidr('10.0.0.1/32')).toBeNull();
  });
});
