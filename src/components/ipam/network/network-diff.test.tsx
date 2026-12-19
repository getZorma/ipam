import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/components/ipam/address/test-utils';
import type { EditNetworkPreviewDto } from '@/server/contracts/networks';
import { NetworkDiff } from './network-diff';

const preview: EditNetworkPreviewDto = {
  fields: [{ field: 'dnsDomain', before: 'alt.example.test', after: 'neu.example.test' }],
  gateways: [
    {
      change: 'removed',
      address: '10.0.0.1',
      before: { address: '10.0.0.1', role: 'primary' },
      after: null,
    },
    {
      change: 'added',
      address: '10.0.0.254',
      before: null,
      after: {
        address: '10.0.0.254',
        role: 'vrrp_vip',
        groupNo: 1,
        priority: 100,
        device: null,
        isDefaultRoute: true,
        note: null,
      },
    },
  ],
  dhcpRangesChanged: true,
  dnsChanged: false,
  gatewaysChanged: true,
  requiresReauth: true,
  conflicts: [
    {
      address: '10.0.0.254',
      code: 'occupied',
      existing: { id: 5, status: 'assigned', hostname: 'printer' },
      resolvable: true,
    },
    { address: '10.0.0.77', code: 'customer_assigned', resolvable: false },
  ],
  warnings: [],
  committable: false,
};

describe('NetworkDiff', () => {
  it('zeigt Gateway-Änderungen farblich markiert mit Art der Änderung', () => {
    renderWithIntl(<NetworkDiff preview={preview} confirmed={new Set()} />);
    const items = within(screen.getByTestId('diff-gateways')).getAllByRole('listitem');
    expect(items[0]).toHaveAttribute('data-change', 'removed');
    expect(items[0]).toHaveTextContent('10.0.0.1');
    expect(items[0]).toHaveTextContent('entfällt');
    expect(items[1]).toHaveAttribute('data-change', 'added');
    expect(items[1]).toHaveTextContent('vrrp_vip · #1 · prio 100');
    expect(screen.getByText('DHCP-Bereiche geändert')).toBeInTheDocument();
    expect(screen.getByText('neu.example.test')).toBeInTheDocument();
    expect(screen.getByText('Erneute Anmeldung nötig')).toBeInTheDocument();
  });

  it('listet Konflikte; nur auflösbare lassen sich zur Übernahme bestätigen', async () => {
    const onToggle = vi.fn();
    renderWithIntl(
      <NetworkDiff preview={preview} confirmed={new Set()} onToggleTakeover={onToggle} />,
    );
    const list = screen.getByTestId('conflict-list');
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getAllByRole('checkbox')).toHaveLength(1);
    await userEvent.click(within(list).getByRole('checkbox'));
    expect(onToggle).toHaveBeenCalledWith('10.0.0.254', true);
  });
});
