import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import messages from '@/i18n/messages/de';
import type { VpnConflictDto, VpnTunnelDto } from '@/server/contracts/vpn';
import { ConflictTable } from './conflict-table';
import { TunnelTable } from './tunnel-table';

const wrap = (node: ReactNode) => (
  <NextIntlClientProvider locale="de" messages={messages}>
    {node}
  </NextIntlClientProvider>
);

const siteA = { id: 1, code: 'FRA1', name: 'Frankfurt 1' };
const siteB = { id: 2, code: 'BER1', name: 'Berlin 1' };
const endpoint = (side: 'a' | 'b') => ({
  id: side === 'a' ? 1 : 2,
  side,
  site: side === 'a' ? siteA : siteB,
  deviceName: null,
  gatewayId: null,
  publicEndpoint: null,
  port: null,
  tunnelIp: null,
  publicKey: null,
  ikeId: null,
  asn: null,
  keepalive: null,
});

const tunnel: VpnTunnelDto = {
  id: 7,
  name: 'FRA1-BER1',
  type: 'wireguard',
  siteA,
  siteB,
  status: 'active',
  pool: { id: 1, name: 'Transfer v4' },
  transferPrefix: { id: 99, cidr: '10.255.0.0/31' },
  routing: 'static',
  transit: true,
  mtu: null,
  secretLocation: null,
  notes: null,
  endpoints: { a: endpoint('a'), b: endpoint('b') },
  routes: [],
  conflictCount: 2,
  version: 1,
  createdAt: '2026-12-19T10:00:00.000Z',
  createdBy: 1,
  updatedAt: '2026-12-19T10:00:00.000Z',
  updatedBy: 1,
};

describe('TunnelTable', () => {
  it('zeigt Name (verlinkt), Standorte, Status, Transfernetz und offene Konflikte', () => {
    render(wrap(<TunnelTable tunnels={[tunnel]} />));
    const row = screen.getByRole('link', { name: 'FRA1-BER1' }).closest('tr')!;
    expect(screen.getByRole('link', { name: 'FRA1-BER1' })).toHaveAttribute(
      'href',
      '/vpn/tunnels/7',
    );
    expect(within(row).getByText('FRA1 ↔ BER1')).toBeInTheDocument();
    expect(within(row).getByText('Aktiv')).toBeInTheDocument();
    expect(within(row).getByText('10.255.0.0/31')).toBeInTheDocument();
    expect(within(row).getByText('2')).toBeInTheDocument();
  });

  it('zeigt einen Leerzustand', () => {
    render(wrap(<TunnelTable tunnels={[]} />));
    expect(screen.getByText('Keine Tunnel vorhanden.')).toBeInTheDocument();
  });
});

describe('ConflictTable', () => {
  const conflict: VpnConflictDto = {
    kind: 'transitive',
    tunnelIds: [3, 4],
    siteA,
    siteB,
    cidrA: '10.1.0.0/16',
    cidrB: '10.1.4.0/24',
    prefixAId: 5,
    prefixBId: null,
    overridden: false,
  };

  it('unterscheidet offene und akzeptierte Überschneidungen', () => {
    render(
      wrap(
        <ConflictTable
          conflicts={[conflict, { ...conflict, cidrB: '10.1.5.0/24', overridden: true }]}
        />,
      ),
    );
    expect(screen.getAllByText('Transitiv')).toHaveLength(2);
    expect(screen.getByText('Offen')).toBeInTheDocument();
    expect(screen.getByText('Akzeptiert (NAT)')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: '#3' })[0]).toHaveAttribute(
      'href',
      '/vpn/tunnels/3',
    );
  });
});
