import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import type { ProblemDetails } from '@/server/contracts/problem';
import { mockCustomers, mockSites } from './support/stammdaten-fixtures';
import { AssignCustomerDialog } from '@/components/ipam/assignment/assign-customer-dialog';
import { CustomerFormDialog } from '@/components/ipam/customer/customer-form-dialog';
import { CustomerRowActions } from '@/components/ipam/customer/customer-row-actions';
import { CustomerSummary } from '@/components/ipam/customer/customer-summary';
import { CustomersTable } from '@/components/ipam/customer/customers-table';
import { SiteFormDialog } from '@/components/ipam/site/site-form-dialog';
import { SiteRowActions } from '@/components/ipam/site/site-row-actions';
import { SitesTable } from '@/components/ipam/site/sites-table';
import { VlanFormDialog } from '@/components/ipam/vlan/vlan-form-dialog';

// Formular-Tests tippen viel; unter Last (parallele Worker) reichen 5 s nicht immer.
vi.setConfig({ testTimeout: 20_000 });

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const ok = <T,>(data: T) => ({ ok: true as const, data });
const problem = (over: Partial<ProblemDetails>): ProblemDetails => ({
  type: 'urn:zorma-ipam:problem:conflict',
  title: 'Konflikt',
  status: 409,
  code: 'conflict',
  ...over,
});

describe('SiteFormDialog', () => {
  it('prüft mit dem Vertragsschema und sendet normalisierte Werte', async () => {
    const user = userEvent.setup();
    const action = vi.fn().mockResolvedValue(ok({ id: 1 }));
    renderWithIntl(<SiteFormDialog action={action} trigger={<button type="button">Neu</button>} />);
    await user.click(screen.getByRole('button', { name: 'Neu' }));
    const dialog = await screen.findByRole('dialog');

    // Ungültiger Code → Fehler am Feld, Action nicht aufgerufen
    await user.type(within(dialog).getByLabelText(/Code/), 'ungültig!');
    await user.type(within(dialog).getByLabelText(/^Name/), 'Hamburg');
    await user.click(within(dialog).getByRole('button', { name: 'Standort anlegen' }));
    expect(await within(dialog).findByText(/Ungültiges Format/)).toBeInTheDocument();
    expect(action).not.toHaveBeenCalled();

    await user.clear(within(dialog).getByLabelText(/Code/));
    await user.type(within(dialog).getByLabelText(/Code/), 'ham1');
    await user.click(within(dialog).getByRole('button', { name: 'Standort anlegen' }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(action.mock.calls[0]![0]).toMatchObject({ code: 'HAM1', name: 'Hamburg', street: null });
  });

  it('Bearbeiten sendet { id, data } und füllt die Felder vor', async () => {
    const user = userEvent.setup();
    const action = vi.fn().mockResolvedValue(ok({ id: 1 }));
    renderWithIntl(
      <SiteFormDialog
        site={mockSites[0]}
        action={action}
        trigger={<button type="button">Ändern</button>}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Ändern' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText(/Code/)).toHaveValue('FRA1');
    await user.clear(within(dialog).getByLabelText(/^Name/));
    await user.type(within(dialog).getByLabelText(/^Name/), 'Frankfurt Süd');
    await user.click(within(dialog).getByRole('button', { name: 'Bearbeiten' }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(action.mock.calls[0]![0]).toMatchObject({
      id: 1,
      data: { code: 'FRA1', name: 'Frankfurt Süd' },
    });
  });

  it('zeigt Serverfehler übersetzt im Dialog', async () => {
    const user = userEvent.setup();
    const action = vi
      .fn()
      .mockResolvedValue({ ok: false, error: problem({ code: 'duplicate', status: 409 }) });
    renderWithIntl(<SiteFormDialog action={action} trigger={<button type="button">Neu</button>} />);
    await user.click(screen.getByRole('button', { name: 'Neu' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Code/), 'FRA1');
    await user.type(within(dialog).getByLabelText(/^Name/), 'Doppelt');
    await user.click(within(dialog).getByRole('button', { name: 'Standort anlegen' }));
    expect(await within(dialog).findByText('Ein solcher Eintrag existiert bereits.')).toBeVisible();
  });
});

describe('VlanFormDialog', () => {
  it('Standort ist beim Anlegen wählbar, beim Bearbeiten fest', async () => {
    const user = userEvent.setup();
    const action = vi.fn().mockResolvedValue(ok({ id: 1 }));
    const sites = mockSites.map(({ id, code, name }) => ({ id, code, name }));
    renderWithIntl(
      <VlanFormDialog sites={sites} action={action} trigger={<button type="button">Neu</button>} />,
    );
    await user.click(screen.getByRole('button', { name: 'Neu' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText(/Standort/), '2');
    await user.type(within(dialog).getByLabelText(/VLAN-ID/), '4095');
    await user.type(within(dialog).getByLabelText(/^Name/), 'Test');
    await user.click(within(dialog).getByRole('button', { name: 'VLAN anlegen' }));
    expect(action).not.toHaveBeenCalled(); // 4095 > 4094
    await user.clear(within(dialog).getByLabelText(/VLAN-ID/));
    await user.type(within(dialog).getByLabelText(/VLAN-ID/), '200');
    await user.click(within(dialog).getByRole('button', { name: 'VLAN anlegen' }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(action.mock.calls[0]![0]).toMatchObject({ siteId: 2, vid: 200, name: 'Test' });
  });
});

describe('CustomerFormDialog', () => {
  it('bietet Status, 2FA-Erzwingung und interne Notiz an und übernimmt sie', async () => {
    const user = userEvent.setup();
    const action = vi.fn().mockResolvedValue(ok({ id: 1 }));
    renderWithIntl(
      <CustomerFormDialog
        customer={mockCustomers[0]}
        action={action}
        trigger={<button type="button">Ändern</button>}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Ändern' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText(/Interne Notiz/)).toHaveValue('Vertrag 4711');
    await user.selectOptions(within(dialog).getByLabelText(/Status/), 'suspended');
    await user.click(within(dialog).getByRole('switch', { name: /Zwei-Faktor/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Bearbeiten' }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(action.mock.calls[0]![0]).toMatchObject({
      id: 1,
      data: { status: 'suspended', require2fa: true, internalNote: 'Vertrag 4711' },
    });
  });
});

describe('Löschen mit Abhängigkeiten', () => {
  it('Standort: bleibt offen und nennt die blockierenden Objekte', async () => {
    const user = userEvent.setup();
    const remove = vi.fn().mockResolvedValue({
      ok: false,
      error: problem({
        code: 'conflict',
        details: { blockedBy: { prefixes: 3, vlans: 1, tunnels: 0 } },
      }),
    });
    renderWithIntl(
      <SiteRowActions
        site={mockSites[0]!}
        actions={{ update: vi.fn(), remove, restore: vi.fn() }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Löschen' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Löschen' }));
    const list = await within(dialog).findByTestId('blocked-list');
    expect(list).toHaveTextContent('3 Prefixe bzw. Netze');
    expect(list).toHaveTextContent('1 VLAN');
    expect(list).not.toHaveTextContent('VPN-Tunnel');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(remove).toHaveBeenCalledWith({ id: 1 });
  });

  it('Kunde: ohne Löschrecht keine Löschen-Schaltfläche', () => {
    renderWithIntl(
      <CustomerRowActions
        customer={mockCustomers[0]!}
        can={{ write: true, delete: false }}
        actions={{ update: vi.fn(), remove: vi.fn(), restore: vi.fn() }}
      />,
    );
    expect(screen.getByRole('button', { name: /Bearbeiten/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Löschen/ })).not.toBeInTheDocument();
  });
});

describe('AssignCustomerDialog', () => {
  const customers = mockCustomers.map(({ id, customerNo, name }) => ({ id, customerNo, name }));

  it('verlangt einen Kunden und sendet Ziel, Kunde und Notiz', async () => {
    const user = userEvent.setup();
    const action = vi.fn().mockResolvedValue(ok({}));
    renderWithIntl(
      <AssignCustomerDialog
        target={{ type: 'prefix', id: 4, label: '10.1.1.0/24' }}
        customers={customers}
        action={action}
        trigger={<button type="button">Zuweisen</button>}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Zuweisen' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('10.1.1.0/24');
    await user.click(within(dialog).getByRole('button', { name: 'Kunden zuweisen' }));
    expect(action).not.toHaveBeenCalled();

    await user.selectOptions(within(dialog).getByLabelText(/Kunde/), '2');
    await user.type(within(dialog).getByLabelText(/Notiz/), 'Vertrag 1');
    await user.click(within(dialog).getByRole('button', { name: 'Kunden zuweisen' }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(action.mock.calls[0]![0]).toEqual({
      targetType: 'prefix',
      id: 4,
      customerId: 2,
      note: 'Vertrag 1',
    });
  });
});

describe('Listen und Kopf', () => {
  it('Standortliste: Zeilenaktionen nur mit Schreibrecht', () => {
    const { rerender } = renderWithIntl(<SitesTable sites={mockSites} emptyText="leer" />);
    expect(screen.queryByRole('button', { name: /Bearbeiten/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'FRA1' })).toHaveAttribute('href', '/sites/1');
    rerender(
      <SitesTable
        sites={mockSites}
        emptyText="leer"
        actions={{ update: vi.fn(), remove: vi.fn(), restore: vi.fn() }}
      />,
    );
    expect(screen.getAllByRole('button', { name: /Bearbeiten/ })).toHaveLength(2);
  });

  it('Kundenliste zeigt Status, Kennzahlen und 2FA-Erzwingung (Betreiber-DTO)', () => {
    renderWithIntl(<CustomersTable customers={mockCustomers} emptyText="leer" />);
    const row = screen.getByRole('link', { name: 'K10002' }).closest('tr')!;
    expect(within(row).getByLabelText('2FA erzwungen')).toBeInTheDocument();
    expect(within(row).getByText('Aktiv')).toBeInTheDocument();
  });

  it('Kunden-Kopf zeigt Sperrhinweis und interne Notiz', () => {
    renderWithIntl(<CustomerSummary customer={{ ...mockCustomers[0]!, status: 'suspended' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Dieser Kunde ist gesperrt');
    expect(screen.getByText('Vertrag 4711')).toBeInTheDocument();
  });

  it('Leerzustand', () => {
    renderWithIntl(<SitesTable sites={[]} emptyText="Keine Standorte gefunden." />);
    expect(screen.getByText('Keine Standorte gefunden.')).toBeInTheDocument();
  });
});
