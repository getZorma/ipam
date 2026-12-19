import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/components/ipam/address/test-utils';
import { mockNetwork, mockNetworkForCustomer } from '@/components/ipam/address/test-fixtures';
import { NetworkSettingsCard } from './network-settings-card';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

describe('NetworkSettingsCard', () => {
  it('zeigt Einstellungen und Gateways mit Rollen-Badge und Schloss – nur lesbar', () => {
    renderWithIntl(<NetworkSettingsCard network={mockNetwork} />);
    expect(screen.getByText('255.255.255.0')).toBeInTheDocument();
    expect(screen.getByText('shared.example.test')).toBeInTheDocument();
    expect(screen.getByText('10.0.0.53, 10.0.1.53')).toBeInTheDocument();
    expect(screen.getByText(/10\.1\.3\.100 – 10\.1\.3\.119/)).toBeInTheDocument();
    const gateways = within(screen.getByTestId('gateways')).getAllByRole('listitem');
    expect(gateways).toHaveLength(3);
    expect(within(gateways[0]!).getByText('VRRP-VIP')).toBeInTheDocument();
    expect(within(gateways[0]!).getByText('Standardroute')).toBeInTheDocument();
    expect(within(gateways[1]!).getByText('rt-fra1-a')).toBeInTheDocument();
    // keine Eingabefelder, kein Speichern
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('zeigt „Netz bearbeiten“ nur mit Recht und Link', () => {
    const { unmount } = renderWithIntl(
      <NetworkSettingsCard network={mockNetwork} editHref="/networks/6/edit" />,
    );
    expect(screen.getByRole('link', { name: 'Netz bearbeiten' })).toHaveAttribute(
      'href',
      '/networks/6/edit',
    );
    unmount();

    renderWithIntl(
      <NetworkSettingsCard
        network={{
          ...mockNetwork,
          capabilities: { ...mockNetwork.capabilities, canEditNetwork: false },
        }}
        editHref="/networks/6/edit"
      />,
    );
    expect(screen.queryByRole('link', { name: 'Netz bearbeiten' })).toBeNull();
  });

  it('Kundenportal: ohne Bearbeiten-Knopf, ohne Gerätenamen, mit Hinweis auf geteiltes Netz', () => {
    renderWithIntl(<NetworkSettingsCard network={mockNetworkForCustomer} />);
    expect(screen.queryByRole('link', { name: 'Netz bearbeiten' })).toBeNull();
    expect(screen.queryByText('rt-fra1-a')).toBeNull();
    expect(screen.getByText(/Geteiltes Netz/)).toBeInTheDocument();
    expect(within(screen.getByTestId('gateways')).getAllByRole('listitem')).toHaveLength(3);
  });
});
