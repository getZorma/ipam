import { describe, expect, it } from 'vitest';
import { parsePrefix } from '@/lib/ip';
import type { GatewayInput, NetworkSettingsInput } from '../../contracts/networks';
import { type CurrentGateway, diffGateways, validateTarget } from './rules';

const settings = (over: Partial<NetworkSettingsInput> = {}): NetworkSettingsInput => ({
  vlanId: null,
  dnsDomain: null,
  dnsServers: [],
  dhcpMode: 'none',
  dhcpNote: null,
  dhcpRanges: [],
  gateways: [],
  ...over,
});
const gw = (address: string, over: Partial<GatewayInput> = {}): GatewayInput => ({
  address,
  role: 'primary',
  groupNo: null,
  priority: null,
  device: null,
  isDefaultRoute: false,
  note: null,
  ...over,
});
const codes = (network: string, input: NetworkSettingsInput) =>
  validateTarget(parsePrefix(network), input).conflicts.map((c) => `${c.address} ${c.code}`);

describe('validateTarget', () => {
  it('akzeptiert eine gültige Konfiguration und nummeriert die Gateways', () => {
    const target = validateTarget(
      parsePrefix('10.0.0.0/24'),
      settings({
        dhcpRanges: [
          { start: '10.0.0.200', end: '10.0.0.250', description: null },
          { start: '10.0.0.100', end: '10.0.0.150', description: 'früh' },
        ],
        gateways: [
          gw('10.0.0.1', { role: 'vrrp_vip', groupNo: 1 }),
          gw('10.0.0.2', { role: 'fhrp_member', groupNo: 1 }),
        ],
      }),
    );
    expect(target.issues).toEqual([]);
    expect(target.conflicts).toEqual([]);
    expect(target.gateways.map((g) => g.sort)).toEqual([0, 1]);
    // Bereiche aufsteigend sortiert.
    expect(target.dhcpRanges.map((r) => r.startText)).toEqual(['10.0.0.100', '10.0.0.200']);
  });

  it('meldet jeden Regelverstoß der Gateway-Liste als nicht bestätigbaren Konflikt', () => {
    expect(codes('10.0.0.0/24', settings({ gateways: [gw('10.0.1.1')] }))).toEqual([
      '10.0.1.1 outside_network',
    ]);
    expect(codes('10.0.0.0/24', settings({ gateways: [gw('10.0.0.0')] }))).toEqual([
      '10.0.0.0 reserved_address',
    ]);
    expect(codes('10.0.0.0/24', settings({ gateways: [gw('10.0.0.255')] }))).toEqual([
      '10.0.0.255 reserved_address',
    ]);
    expect(codes('10.0.0.0/24', settings({ gateways: [gw('10.0.0.1'), gw('10.0.0.2')] }))).toEqual([
      '10.0.0.2 multiple_primary',
    ]);
    expect(
      codes(
        '10.0.0.0/24',
        settings({ gateways: [gw('10.0.0.1'), gw('10.0.0.1', { role: 'anycast' })] }),
      ),
    ).toEqual(['10.0.0.1 duplicate']);
    const all = validateTarget(
      parsePrefix('10.0.0.0/24'),
      settings({ gateways: [gw('10.0.0.0'), gw('10.0.0.9', { role: 'fhrp_member', groupNo: 3 })] }),
    );
    expect(all.conflicts.every((c) => c.resolvable === false)).toBe(true);
    expect(all.conflicts.map((c) => c.code)).toEqual(['reserved_address', 'member_without_vip']);
  });

  it('kennt die Sonderfälle /31, /32, /127 und Subnet-Router-Anycast', () => {
    expect(
      codes(
        '10.0.0.0/31',
        settings({ gateways: [gw('10.0.0.0'), gw('10.0.0.1', { role: 'secondary' })] }),
      ),
    ).toEqual([]);
    expect(codes('10.0.0.7/32', settings({ gateways: [gw('10.0.0.7')] }))).toEqual([]);
    expect(codes('2001:db8::/64', settings({ gateways: [gw('2001:db8::')] }))).toEqual([
      '2001:db8:: reserved_address',
    ]);
    // IPv6 kennt keine Broadcastadresse.
    expect(
      codes('2001:db8::/64', settings({ gateways: [gw('2001:db8::ffff:ffff:ffff:ffff')] })),
    ).toEqual([]);
    expect(codes('2001:db8::/127', settings({ gateways: [gw('2001:db8::')] }))).toEqual([]);
    expect(codes('2001:db8::/64', settings({ gateways: [gw('10.0.0.1')] }))).toEqual([
      '10.0.0.1 outside_network',
    ]);
  });

  it('VIP und Mitglieder: gleiche Gruppe verlangt, VRRP wie HSRP', () => {
    const member = (groupNo: number | null) => gw('10.0.0.2', { role: 'fhrp_member', groupNo });
    expect(
      codes(
        '10.0.0.0/24',
        settings({ gateways: [gw('10.0.0.1', { role: 'hsrp_vip', groupNo: 4 }), member(4)] }),
      ),
    ).toEqual([]);
    expect(
      codes(
        '10.0.0.0/24',
        settings({ gateways: [gw('10.0.0.1', { role: 'vrrp_vip', groupNo: 4 }), member(5)] }),
      ),
    ).toEqual(['10.0.0.2 member_without_vip']);
    expect(
      codes(
        '10.0.0.0/24',
        settings({ gateways: [gw('10.0.0.1', { role: 'vrrp_vip' }), member(null)] }),
      ),
    ).toEqual([]);
    // Ein `primary` ist keine VIP.
    expect(codes('10.0.0.0/24', settings({ gateways: [gw('10.0.0.1'), member(null)] }))).toEqual([
      '10.0.0.2 member_without_vip',
    ]);
  });

  it('DHCP-Bereiche: Gateway darin, außerhalb des Netzes, verdreht, überlappend', () => {
    const range = (start: string, end: string) => ({ start, end, description: null });
    expect(
      codes(
        '10.0.0.0/24',
        settings({ dhcpRanges: [range('10.0.0.10', '10.0.0.20')], gateways: [gw('10.0.0.20')] }),
      ),
    ).toEqual(['10.0.0.20 in_dhcp_range']);
    const issues = (ranges: ReturnType<typeof range>[]) =>
      validateTarget(parsePrefix('10.0.0.0/24'), settings({ dhcpRanges: ranges })).issues.map(
        (i) => `${i.path} ${i.code}`,
      );
    expect(issues([range('10.0.0.10', '10.0.1.20')])).toEqual([
      'settings.dhcpRanges.0.end dhcp_range_outside_network',
    ]);
    expect(issues([range('2001:db8::1', '2001:db8::2')])).toEqual([
      'settings.dhcpRanges.0.start dhcp_range_outside_network',
    ]);
    expect(issues([range('10.0.0.20', '10.0.0.10')])).toEqual([
      'settings.dhcpRanges.0.end dhcp_range_reversed',
    ]);
    expect(issues([range('10.0.0.10', '10.0.0.20'), range('10.0.0.15', '10.0.0.30')])).toEqual([
      'settings.dhcpRanges.1.start dhcp_range_overlap',
    ]);
    // Angrenzend ist keine Überlappung; ein Bereich aus einer Adresse ist zulässig.
    expect(issues([range('10.0.0.10', '10.0.0.20'), range('10.0.0.21', '10.0.0.21')])).toEqual([]);
  });
});

describe('diffGateways', () => {
  const current = (
    address: string,
    last: number,
    over: Partial<CurrentGateway> = {},
  ): CurrentGateway => ({
    id: last,
    addressId: 100 + last,
    value: BigInt(0x0a000000 + last),
    address,
    role: 'primary',
    groupNo: null,
    priority: null,
    device: null,
    isDefaultRoute: false,
    sort: 0,
    note: null,
    ...over,
  });
  const target = (inputs: GatewayInput[]) =>
    validateTarget(parsePrefix('10.0.0.0/24'), settings({ gateways: inputs })).gateways;

  it('erkennt unveränderte Listen', () => {
    const diff = diffGateways([current('10.0.0.1', 1)], target([gw('10.0.0.1')]));
    expect(diff).toEqual({ added: [], removed: [], modified: [], changed: false });
  });

  it('unterscheidet hinzugefügt, entfernt und geändert – Vergleich über die Adresse', () => {
    const diff = diffGateways(
      [current('10.0.0.1', 1), current('10.0.0.2', 2, { role: 'secondary', sort: 1 })],
      target([
        gw('10.0.0.2', { role: 'secondary', device: 'rtr-b' }),
        gw('10.0.0.3', { role: 'anycast' }),
      ]),
    );
    expect(diff.changed).toBe(true);
    expect(diff.removed.map((g) => g.address)).toEqual(['10.0.0.1']);
    expect(diff.added.map((g) => g.address)).toEqual(['10.0.0.3']);
    expect(diff.modified.map((m) => [m.before.address, m.before.device, m.after.device])).toEqual([
      ['10.0.0.2', null, 'rtr-b'],
    ]);
  });

  it('wertet auch eine geänderte Reihenfolge als Änderung', () => {
    const diff = diffGateways(
      [current('10.0.0.1', 1), current('10.0.0.2', 2, { role: 'secondary', sort: 1 })],
      target([gw('10.0.0.2', { role: 'secondary' }), gw('10.0.0.1')]),
    );
    expect(diff.added).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(diff.modified).toHaveLength(2);
    expect(diff.changed).toBe(true);
  });
});
