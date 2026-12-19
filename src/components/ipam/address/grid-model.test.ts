import { describe, expect, it } from 'vitest';
import { mockAddressView } from '@/components/ipam/address/test-fixtures';
import { buildGrid, gridSupported } from './grid-model';

describe('Rasteransicht', () => {
  it('unterstützt nur IPv4 bis /22', () => {
    expect(gridSupported('10.1.3.0/24')).toBe(true);
    expect(gridSupported('10.0.0.0/22')).toBe(true);
    expect(gridSupported('10.0.0.0/21')).toBe(false);
    expect(gridSupported('2001:db8::/64')).toBe(false);
  });

  it('bildet je Adresse eine Zelle (Status, frei, DHCP, nicht nutzbar)', () => {
    const cells = buildGrid('10.1.3.0/24', mockAddressView);
    expect(cells).toHaveLength(256);
    expect(cells[0]).toMatchObject({ kind: 'unusable', ip: '10.1.3.0' });
    expect(cells[255]).toMatchObject({ kind: 'unusable', ip: '10.1.3.255' });
    expect(cells[1]).toMatchObject({ kind: 'address', status: 'gateway' });
    expect(cells[4]).toMatchObject({ kind: 'free', rangeStart: '10.1.3.4' });
    expect(cells[10]).toMatchObject({ kind: 'address', status: 'assigned' });
    expect(cells[110]).toMatchObject({ kind: 'dhcp', description: 'Gäste' });
    expect(cells[200]).toMatchObject({ kind: 'free' });
  });

  it('kennzeichnet nicht geladene Bereiche', () => {
    const cells = buildGrid('10.1.3.0/24', { rows: [], nextCursor: 'x' });
    expect(cells[5]).toMatchObject({ kind: 'unknown' });
  });
});
