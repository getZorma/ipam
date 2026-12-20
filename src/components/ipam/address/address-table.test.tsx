import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressCustomerDto } from '@/server/contracts/addresses';
import {
  mockAddressView,
  mockAddresses,
  mockNetwork,
  mockNetworkForCustomer,
} from '@/components/ipam/address/test-fixtures';
import { AddressTable } from './address-table';
import type { AddressCallbacks, AnyAddressView } from './types';
import { registerReauthHandler } from '@/lib/client/reauth';
import { renderWithIntl } from '@/lib/client/test-utils';

// userEvent-lastige Komponententests brauchen auf ausgelasteten Rechnern mehr Zeit.
vi.setConfig({ testTimeout: 30_000 });

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/networks/6',
  useSearchParams: () => new URLSearchParams(),
}));

const ok = <T,>(value: T) => Promise.resolve({ ok: true as const, data: { value } });

function callbacks(): Required<AddressCallbacks> {
  return {
    update: vi.fn(() => ok(mockAddresses[3]!)),
    release: vi.fn(() => ok(null)),
    bulk: vi.fn(() => ok({ affected: 2 })),
    create: vi.fn(() => ok(mockAddresses[3]!)),
    allocate: vi.fn(() => ok([mockAddresses[3]!])),
    nextFree: vi.fn(() => ok(['10.1.3.4', '10.1.3.5'])),
    history: vi.fn(() => ok([])),
  };
}

function renderStaff(cb: AddressCallbacks = callbacks(), view: AnyAddressView = mockAddressView) {
  return renderWithIntl(
    <AddressTable
      networkId={6}
      networkCidr="10.1.3.0/24"
      view={view}
      capabilities={mockNetwork.capabilities}
      userType="staff"
      callbacks={cb}
    />,
  );
}

beforeEach(() => refresh.mockClear());

describe('AddressTable – Betreiber', () => {
  it('zeigt belegte Zeilen, freie Abschnitte und das DHCP-Band', () => {
    renderStaff();
    const rows = screen.getAllByRole('row');
    expect(rows.some((row) => row.getAttribute('data-row') === 'dhcp')).toBe(true);
    expect(screen.getByText('frei: 10.1.3.4 – 10.1.3.9 (6)')).toBeInTheDocument();
    expect(screen.getByText(/10\.1\.3\.100–10\.1\.3\.119/)).toBeInTheDocument();
    expect(screen.getByText('fw.kunde-a.test')).toBeInTheDocument();
  });

  it('Gateway-Zeilen haben ein Schloss, keine Auswahl und keine Zeilenaktionen', () => {
    renderStaff();
    const gatewayRows = screen
      .getAllByRole('row')
      .filter((row) => row.getAttribute('data-row') === 'gateway');
    expect(gatewayRows).toHaveLength(3);
    for (const row of gatewayRows) {
      expect(within(row).getByRole('img', { name: /Gateway/ })).toBeInTheDocument();
      expect(within(row).queryByRole('checkbox')).toBeNull();
      expect(within(row).queryByRole('button')).toBeNull();
    }
    const normal = screen
      .getAllByRole('row')
      .find((row) => row.getAttribute('data-row') === 'address')!;
    expect(within(normal).getByRole('checkbox')).toBeInTheDocument();
    expect(within(normal).getByRole('button')).toBeInTheDocument();
  });

  it('„Vergeben“ im freien Abschnitt legt die gewählte Adresse an', async () => {
    const cb = callbacks();
    renderStaff(cb);
    const freeRow = screen
      .getAllByRole('row')
      .find((row) => row.getAttribute('data-row') === 'free')!;
    await userEvent.click(within(freeRow).getByRole('button', { name: 'Vergeben' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('IP-Adresse')).toHaveValue('10.1.3.4');
    await userEvent.type(within(dialog).getByLabelText('Hostname'), 'web01.example.test');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Anlegen' }));
    await waitFor(() => expect(cb.create).toHaveBeenCalledOnce());
    expect(cb.create).toHaveBeenCalledWith(
      expect.objectContaining({
        networkId: 6,
        address: '10.1.3.4',
        hostname: 'web01.example.test',
      }),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('lehnt ungültige Eingaben im Dialog clientseitig ab', async () => {
    const cb = callbacks();
    renderStaff(cb);
    await userEvent.click(screen.getByRole('button', { name: 'Adresse anlegen' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('IP-Adresse'), '10.1.3');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Anlegen' }));
    expect(await within(dialog).findByText(/Ungültige IP-Adresse/)).toBeInTheDocument();
    expect(cb.create).not.toHaveBeenCalled();
  });

  it('Ablehnung des Servers (Gateway-IP) steht im Dialog am Adressfeld, nicht nur im Toast', async () => {
    const cb = callbacks();
    cb.create = vi.fn(() =>
      Promise.resolve({
        ok: false as const,
        error: {
          type: 'urn:zorma-ipam:problem:gateway_protected',
          title: 'gateway_protected',
          status: 409,
          code: 'gateway_protected' as const,
        },
      }),
    );
    renderStaff(cb);
    await userEvent.click(screen.getByRole('button', { name: 'Adresse anlegen' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByLabelText('IP-Adresse');
    await userEvent.type(input, '10.1.3.1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Anlegen' }));
    const message = await within(dialog).findByText(/Gateway-Adressen lassen sich nur über/);
    expect(message).toHaveAttribute('role', 'alert');
    // Die Meldung gehört zum Adressfeld; der Dialog bleibt zur Korrektur offen.
    expect(input.closest('div')!.parentElement).toContainElement(message);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('andere Ablehnungen (z. B. fehlendes Recht) erscheinen im Dialog über den Knöpfen', async () => {
    const cb = callbacks();
    cb.create = vi.fn(() =>
      Promise.resolve({
        ok: false as const,
        error: {
          type: 'urn:zorma-ipam:problem:forbidden',
          title: 'forbidden',
          status: 403,
          code: 'forbidden' as const,
        },
      }),
    );
    renderStaff(cb);
    await userEvent.click(screen.getByRole('button', { name: 'Adresse anlegen' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('IP-Adresse'), '10.1.3.8');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Anlegen' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Berechtigung/);
  });

  it('Inline-Bearbeitung sendet nur geänderte Felder mit Version', async () => {
    const cb = callbacks();
    renderStaff(cb);
    const row = screen.getByText('fw.kunde-a.test').closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: /Aktionen für 10\.1\.3\.10/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /bearbeiten/ }));
    const input = within(row).getByLabelText('Hostname');
    await userEvent.clear(input);
    await userEvent.type(input, 'fw2.kunde-a.test');
    await userEvent.click(within(row).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(cb.update).toHaveBeenCalledOnce());
    expect(cb.update).toHaveBeenCalledWith({
      id: 110,
      version: 1,
      hostname: 'fw2.kunde-a.test',
    });
  });

  it('Mehrfachauswahl: Auswahl-Leiste, Bulk-Freigabe nach Bestätigung', async () => {
    const cb = callbacks();
    renderStaff(cb);
    await userEvent.click(screen.getByRole('checkbox', { name: '10.1.3.10 auswählen' }));
    await userEvent.click(screen.getByRole('checkbox', { name: '10.1.3.20 auswählen' }));
    const region = screen.getByRole('region', { name: 'Mehrfachauswahl' });
    expect(within(region).getByText('2 Adressen ausgewählt')).toBeInTheDocument();
    await userEvent.click(within(region).getByRole('button', { name: 'Freigeben …' }));
    const confirm = await screen.findByRole('alertdialog');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Freigeben' }));
    await waitFor(() =>
      expect(cb.bulk).toHaveBeenCalledWith({ action: 'release', ids: [110, 120] }),
    );
  });

  it('„Alle auswählen“ wählt keine Gateway-Zeilen', async () => {
    renderStaff();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Alle auswählen' }));
    const region = screen.getByRole('region', { name: 'Mehrfachauswahl' });
    // 4 belegte Nicht-Gateway-Adressen im Fixture
    expect(within(region).getByText('4 Adressen ausgewählt')).toBeInTheDocument();
  });

  it('„Nächste freie IP“ zeigt die Vorschau und belegt', async () => {
    const cb = callbacks();
    renderStaff(cb);
    await userEvent.click(screen.getByRole('button', { name: 'Nächste freie IP' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByTestId('nextfree-preview')).toHaveTextContent(
      '10.1.3.4, 10.1.3.5',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Adresse belegen' }));
    await waitFor(() => expect(cb.allocate).toHaveBeenCalledOnce());
    expect(cb.allocate).toHaveBeenCalledWith(expect.objectContaining({ networkId: 6, count: 1 }));
  });

  it('wiederholt die Aktion nach bestätigtem Step-up (reauth_required)', async () => {
    const cb = callbacks();
    let calls = 0;
    cb.release = vi.fn(() => {
      calls += 1;
      return calls === 1
        ? Promise.resolve({
            ok: false as const,
            error: {
              type: 'urn:zorma-ipam:problem:reauth_required',
              title: 'Reauth',
              status: 401,
              code: 'reauth_required' as const,
              details: { maxAgeMinutes: 15 },
            },
          })
        : ok(null);
    });
    const handler = vi.fn(async () => true);
    const unregister = registerReauthHandler(handler);
    renderStaff(cb);
    const row = screen.getByText('fw.kunde-a.test').closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: /Aktionen für/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Freigeben' }));
    const confirm = await screen.findByRole('alertdialog');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Freigeben' }));
    await waitFor(() => expect(cb.release).toHaveBeenCalledTimes(2));
    expect(handler).toHaveBeenCalledWith({ maxAgeMinutes: 15 });
    unregister();
  });

  it('wechselt auf die Rasteransicht (IPv4 /24)', async () => {
    renderStaff();
    await userEvent.click(screen.getByRole('button', { name: 'Raster' }));
    expect(screen.getByTestId('address-grid')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /10\.1\.3\.\d+:/ }).length).toBe(256);
  });
});

describe('AddressTable – Kundensicht', () => {
  const own: AddressCustomerDto = {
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
  const lockedRow: AddressCustomerDto = {
    ...own,
    id: 111,
    address: '10.1.3.11',
    hostname: 'locked.kunde-a.test',
    locked: true,
  };
  const view: AnyAddressView = {
    rows: [
      { type: 'address', address: own },
      { type: 'address', address: lockedRow },
    ],
    nextCursor: null,
  };

  it('zeigt nur erlaubte Bedienung: keine Anlage, keine Freigabe, nur Hostname/Beschreibung', async () => {
    const cb = callbacks();
    renderWithIntl(
      <AddressTable
        networkId={6}
        networkCidr="10.1.3.0/24"
        view={view}
        capabilities={mockNetworkForCustomer.capabilities}
        userType="customer"
        callbacks={cb}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Adresse anlegen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Nächste freie IP' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Alle auswählen' })).toBeNull();
    expect(screen.queryByText('Kunde')).toBeNull();

    const row = screen.getByText('fw.kunde-a.test').closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: /Aktionen für/ }));
    expect(await screen.findByRole('menuitem', { name: /bearbeiten/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Freigeben' })).toBeNull();
  });

  it('bietet für gesperrte Zeilen keine Bearbeitung an', async () => {
    renderWithIntl(
      <AddressTable
        networkId={6}
        networkCidr="10.1.3.0/24"
        view={view}
        capabilities={mockNetworkForCustomer.capabilities}
        userType="customer"
        callbacks={callbacks()}
      />,
    );
    const row = screen.getByText('10.1.3.11').closest('tr')!;
    await userEvent.click(within(row).getByRole('button', { name: /Aktionen für/ }));
    expect(await screen.findByRole('menuitem', { name: /Details/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /bearbeiten/ })).toBeNull();
  });
});
