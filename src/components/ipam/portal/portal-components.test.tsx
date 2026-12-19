import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { mockNetworkForCustomer } from '@/components/ipam/address/test-fixtures';
import { AddressTable } from '@/components/ipam/address/address-table';
import { NetworkSettingsCard } from '@/components/ipam/network/network-settings-card';
import { renderWithIntl } from '@/lib/client/test-utils';
import type { AddressCustomerDto } from '@/server/contracts/addresses';
import type { CustomerActor } from '@/server/authz/types';
import type { PrefixCustomerDto } from '@/server/contracts/prefixes';
import { customerActor } from '@tests/factories/actors';
import { customerIdsOf, resolveActiveCustomerId } from './active-customer';
import { PortalNetworkList } from './network-list';
import { UsageMeter } from './usage-meter';

// userEvent-lastige Komponententests brauchen auf ausgelasteten Rechnern mehr Zeit.
vi.setConfig({ testTimeout: 30_000 });

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/portal/networks/4',
  useSearchParams: () => new URLSearchParams(),
}));

const network = (
  id: number,
  cidr: string,
  extra: Partial<PrefixCustomerDto> = {},
): PrefixCustomerDto => ({
  id,
  family: cidr.includes(':') ? 6 : 4,
  cidr,
  prefixLen: Number(cidr.split('/')[1]),
  kind: 'network',
  name: null,
  description: null,
  status: 'active',
  parentId: null,
  site: { id: 1, code: 'FRA1', name: 'Frankfurt 1' },
  ...extra,
});

describe('PortalNetworkList', () => {
  it('listet Netze mit Link auf die Netzseite und Auslastung; IPv6 ohne Prozentwert', () => {
    renderWithIntl(
      <PortalNetworkList
        networks={[
          network(4, '10.1.1.0/24', {
            name: 'Server',
            usage: { unit: 'addresses', used: '2', total: '254', percent: 0.8 },
          }),
          network(9, '2001:db8:1::/64', {
            usage: { unit: 'count', used: '12', total: null, percent: null },
          }),
        ]}
        moreHref="/portal/networks?cursor=abc"
      />,
    );
    expect(screen.getByRole('link', { name: '10.1.1.0/24' })).toHaveAttribute(
      'href',
      '/portal/networks/4',
    );
    expect(screen.getByText('Server')).toBeInTheDocument();
    expect(screen.getByText(/0,8\s?% belegt/)).toBeInTheDocument();
    expect(screen.getByText('12 belegt')).toBeInTheDocument();
    expect(screen.queryByText(/%.*2001/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Weitere Netze laden' })).toHaveAttribute(
      'href',
      '/portal/networks?cursor=abc',
    );
  });

  it('zeigt einen Leerzustand', () => {
    renderWithIntl(<PortalNetworkList networks={[]} />);
    expect(screen.getByText('Es sind keine Netze vorhanden.')).toBeInTheDocument();
  });
});

describe('UsageMeter', () => {
  it('zeigt ohne Daten einen Strich', () => {
    renderWithIntl(<UsageMeter usage={undefined} />);
    expect(screen.getByText('–')).toBeInTheDocument();
  });
});

describe('Kundenumschalter-Logik', () => {
  const reseller: CustomerActor = customerActor('customer_admin', [3, 7]);

  it('kennt die Kunden aus den Rollen, Heimat-Mandant zuerst', () => {
    expect(customerIdsOf(reseller)).toEqual([3, 7]);
  });

  it('übernimmt nur Kunden, für die der Akteur eine Rolle hat', () => {
    expect(resolveActiveCustomerId(reseller, '7')).toBe(7);
    expect(resolveActiveCustomerId(reseller, '99')).toBe(3);
    expect(resolveActiveCustomerId(reseller, 'abc')).toBe(3);
    expect(resolveActiveCustomerId(reseller, undefined)).toBe(3);
  });
});

describe('Portal – geteilte Komponenten mit Kunden-DTOs', () => {
  it('Einstellungen: kein Bearbeiten-Knopf, keine Eingabefelder, Gateways nur lesend', () => {
    renderWithIntl(<NetworkSettingsCard network={mockNetworkForCustomer} />);
    expect(screen.queryByRole('link', { name: /bearbeiten/i })).toBeNull();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.getByText(/Geteiltes Netz/)).toBeInTheDocument();
    const gateways = within(screen.getByTestId('gateways')).getAllByRole('listitem');
    expect(gateways).toHaveLength(3);
  });

  it('Einzel-IP-Liste: nur Hostname/Beschreibung editierbar, Netz-Spalte mit Link', async () => {
    const address: AddressCustomerDto = {
      id: 110,
      networkId: 6,
      family: 4,
      address: '10.1.3.10',
      status: 'assigned',
      hostname: 'fw.kunde-a.test',
      description: null,
      mac: null,
      gatewayRole: null,
      locked: false,
      assigned: true,
      version: 1,
      updatedAt: '2026-12-10T09:30:00.000Z',
    };
    const update = vi.fn(async () => ({
      ok: true as const,
      data: { value: address, mock: false },
    }));
    renderWithIntl(
      <AddressTable
        networkId={0}
        networkCidr=""
        view={{ rows: [{ type: 'address', address }], nextCursor: null }}
        capabilities={{
          ...mockNetworkForCustomer.capabilities,
          editableAddressFields: ['hostname', 'description'],
        }}
        userType="customer"
        allowGrid={false}
        showNetwork
        networkLabels={{ 6: '10.1.3.0/24' }}
        networkHref={(id) => `/portal/networks/${id}`}
        callbacks={{ update }}
      />,
    );
    expect(screen.getByRole('link', { name: '10.1.3.0/24' })).toHaveAttribute(
      'href',
      '/portal/networks/6',
    );
    expect(screen.queryByRole('button', { name: 'Adresse anlegen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Raster' })).toBeNull();

    const row = screen.getByText('fw.kunde-a.test').closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: /Aktionen für/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /bearbeiten/ }));
    expect(within(row).getByLabelText('Hostname')).toBeEnabled();
    const description = within(row).getByLabelText('Beschreibung');
    await userEvent.type(description, 'Firewall');
    await userEvent.click(within(row).getByRole('button', { name: 'Speichern' }));
    expect(update).toHaveBeenCalledWith({ id: 110, version: 1, description: 'Firewall' });
  });

  it('Detail-Seitenleiste: Felder außerhalb von editableAddressFields sind gesperrt', async () => {
    const address: AddressCustomerDto = {
      id: 5,
      networkId: 6,
      family: 4,
      address: '10.1.3.5',
      status: 'assigned',
      hostname: 'a.test',
      description: null,
      mac: null,
      gatewayRole: null,
      locked: false,
      assigned: true,
      version: 2,
      updatedAt: '2026-12-10T09:30:00.000Z',
    };
    renderWithIntl(
      <AddressTable
        networkId={0}
        networkCidr=""
        view={{ rows: [{ type: 'address', address }], nextCursor: null }}
        capabilities={{
          ...mockNetworkForCustomer.capabilities,
          editableAddressFields: ['hostname', 'description'],
        }}
        userType="customer"
        allowGrid={false}
        callbacks={{ update: vi.fn() }}
      />,
    );
    const row = screen.getByText('a.test').closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: /Aktionen für/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Details/ }));
    const sheet = await screen.findByTestId('address-sheet');
    expect(within(sheet).getByLabelText('Hostname')).toBeEnabled();
    expect(within(sheet).getByLabelText('MAC-Adresse')).toBeDisabled();
    expect(within(sheet).getByLabelText('Status')).toBeDisabled();
    expect(within(sheet).queryByLabelText('Interne Notiz')).toBeNull();
    expect(within(sheet).queryByLabelText('Für Kunden sperren')).toBeNull();
  });
});
