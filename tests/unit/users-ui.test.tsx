import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { CreateUserDialog } from '@/components/ipam/user/create-user-dialog';
import { PortalCreateUserDialog, PortalUsersTable } from '@/components/ipam/user/portal-users';
import { RolesEditor, type RoleRow } from '@/components/ipam/user/roles-editor';
import { UserActions } from '@/components/ipam/user/user-actions';
import { UsersTable } from '@/components/ipam/user/users-table';
import { renderWithIntl } from '@/lib/client/test-utils';
import type { UserCustomerDto, UserStaffDto } from '@/server/contracts/users';

// Formular-Tests tippen viel; unter Last (parallele Worker) reichen 5 s nicht immer.
vi.setConfig({ testTimeout: 20_000 });

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const sites = [{ id: 1, code: 'FRA1', name: 'Frankfurt 1' }];
const customers = [
  { id: 1, customerNo: 'K1', name: 'Kunde A' },
  { id: 2, customerNo: 'K2', name: 'Kunde B' },
];

const staffUser: UserStaffDto = {
  id: 7,
  email: 'nora@example.test',
  displayName: 'Nora Netz',
  status: 'active',
  lastLoginAt: null,
  roles: [
    { role: 'netadmin', scope: { type: 'site', siteId: 1 }, scopeLabel: 'FRA1', source: 'manual' },
    { role: 'readonly', scope: { type: 'global' }, scopeLabel: null, source: 'entra_group' },
  ],
  hasTotp: false,
  type: 'staff',
  customer: null,
  username: null,
  locale: 'de',
  hasPassword: true,
  mustChangePassword: false,
  entraLinkPending: false,
  identities: [],
  deletedAt: null,
  createdAt: '2026-12-01T08:00:00.000Z',
  createdBy: 1,
  updatedAt: '2026-12-01T08:00:00.000Z',
  updatedBy: 1,
};

const ok = <T,>(data: T) => ({ ok: true as const, data });

function Harness({ type, initial = [] }: { type: 'staff' | 'customer'; initial?: RoleRow[] }) {
  const [rows, setRows] = useState<RoleRow[]>(initial);
  return (
    <>
      <RolesEditor
        userType={type}
        value={rows}
        onChange={setRows}
        sites={sites}
        customers={customers}
      />
      <output data-testid="value">{JSON.stringify(rows)}</output>
    </>
  );
}

const options = (select: HTMLElement) =>
  within(select)
    .getAllByRole('option')
    .map((o) => o.textContent);

describe('RolesEditor', () => {
  it('bietet für Betreiber nur zulässige Rollen und Geltungsbereiche an', async () => {
    const user = userEvent.setup();
    renderWithIntl(<Harness type="staff" />);
    await user.click(screen.getByRole('button', { name: 'Rolle hinzufügen' }));
    const role = screen.getByLabelText('Rolle');
    expect(options(role)).toEqual(['Superadmin', 'Netzadmin', 'Operator', 'Nur lesen']);

    // Superadmin gilt nur global: Geltungsbereich wählbar nicht
    await user.selectOptions(role, 'superadmin');
    const scope = screen.getByLabelText('Geltungsbereich');
    expect(options(scope)).toEqual(['Global']);
    expect(scope).toBeDisabled();

    // Netzadmin: global oder Standort; Standort verlangt eine Auswahl
    await user.selectOptions(role, 'netadmin');
    expect(options(screen.getByLabelText('Geltungsbereich'))).toEqual(['Global', 'Standort']);
    await user.selectOptions(screen.getByLabelText('Geltungsbereich'), 'site');
    expect(screen.getByLabelText('Standort')).toBeInvalid();
    await user.selectOptions(screen.getByLabelText('Standort'), '1');
    expect(JSON.parse(screen.getByTestId('value').textContent!)).toEqual([
      { role: 'netadmin', scope: { type: 'site', siteId: 1 } },
    ]);
  });

  it('Kundenbenutzer: nur Kundenrollen und Kunden-Scope; Betreiberrollen fehlen', async () => {
    const user = userEvent.setup();
    renderWithIntl(<Harness type="customer" />);
    await user.click(screen.getByRole('button', { name: 'Rolle hinzufügen' }));
    expect(options(screen.getByLabelText('Rolle'))).toEqual([
      'Nur lesen',
      'Kunde-Admin',
      'Kunde-Benutzer',
    ]);
    expect(options(screen.getByLabelText('Geltungsbereich'))).toEqual(['Kunde']);
  });

  it('Rolle wechseln setzt einen unzulässigen Geltungsbereich zurück; Entfernen funktioniert', async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <Harness type="staff" initial={[{ role: 'operator', scope: { type: 'site', siteId: 1 } }]} />,
    );
    await user.selectOptions(screen.getByLabelText('Rolle'), 'superadmin');
    expect(JSON.parse(screen.getByTestId('value').textContent!)).toEqual([
      { role: 'superadmin', scope: { type: 'global' } },
    ]);
    await user.click(screen.getByRole('button', { name: 'Entfernen' }));
    expect(screen.getByText(/Keine Rollen vergeben/)).toBeInTheDocument();
  });
});

describe('CreateUserDialog', () => {
  it('Netzadmin ohne user.manage: nur Kundenbenutzer, kein Betreiber-Typ', async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <CreateUserDialog
        action={vi.fn()}
        canCreateStaff={false}
        customers={customers}
        sites={sites}
        trigger={<button type="button">Neu</button>}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Neu' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByLabelText(/Art des Kontos/)).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText(/^Kunde/)).toBeInTheDocument();
  });

  it('Superadmin legt Betreiber mit Rolle an und sieht den Einladungslink', async () => {
    const user = userEvent.setup();
    const action = vi.fn().mockResolvedValue(
      ok({
        user: { ...staffUser, displayName: 'Neu Person' },
        inviteLink: 'https://ipam.test/invite/abc',
      }),
    );
    renderWithIntl(
      <CreateUserDialog
        action={action}
        canCreateStaff
        customers={customers}
        sites={sites}
        trigger={<button type="button">Neu</button>}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Neu' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Anzeigename/), 'Neu Person');
    await user.type(within(dialog).getByLabelText(/E-Mail-Adresse/), 'Neu@Example.test');
    await user.click(within(dialog).getByRole('button', { name: 'Rolle hinzufügen' }));
    await user.selectOptions(within(dialog).getByLabelText('Rolle'), 'readonly');
    await user.click(within(dialog).getByRole('button', { name: 'Benutzer anlegen' }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(action.mock.calls[0]![0]).toMatchObject({
      type: 'staff',
      customerId: null,
      email: 'neu@example.test',
      displayName: 'Neu Person',
      roles: [{ role: 'readonly', scope: { type: 'global' } }],
      sendInvite: true,
    });
    const link = await screen.findByRole('textbox', { name: 'Einladungslink' });
    expect(link).toHaveValue('https://ipam.test/invite/abc');
  });

  it('Kundenbenutzer ohne Kunde wird abgelehnt', async () => {
    const user = userEvent.setup();
    const action = vi.fn();
    renderWithIntl(
      <CreateUserDialog
        action={action}
        canCreateStaff
        customers={customers}
        sites={sites}
        trigger={<button type="button">Neu</button>}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Neu' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText(/Art des Kontos/), 'customer');
    await user.type(within(dialog).getByLabelText(/Anzeigename/), 'X');
    await user.type(within(dialog).getByLabelText(/E-Mail-Adresse/), 'x@example.test');
    await user.click(within(dialog).getByRole('button', { name: 'Benutzer anlegen' }));
    await waitFor(() => expect(within(dialog).getAllByRole('alert').length).toBeGreaterThan(0));
    expect(action).not.toHaveBeenCalled();
  });
});

describe('UserActions', () => {
  it('zeigt „letzter Superadmin“ im Dialog an und bleibt offen', async () => {
    const user = userEvent.setup();
    const update = vi.fn().mockResolvedValue({
      ok: false,
      error: { type: 'x', title: 'x', status: 409, code: 'last_superadmin' },
    });
    renderWithIntl(
      <UserActions
        user={staffUser}
        actions={{ update, remove: vi.fn(), resendInvite: vi.fn(), resetTotp: vi.fn() }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Deaktivieren' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Deaktivieren' }));
    expect(
      await within(dialog).findByText('Der letzte lokale Superadmin muss erhalten bleiben.'),
    ).toBeVisible();
    expect(update).toHaveBeenCalledWith({ id: 7, data: { status: 'disabled' } });
  });

  it('„Einladung erneut senden“ nur für eingeladene Konten', () => {
    const noop = { update: vi.fn(), remove: vi.fn(), resendInvite: vi.fn(), resetTotp: vi.fn() };
    const { rerender } = renderWithIntl(<UserActions user={staffUser} actions={noop} />);
    expect(
      screen.queryByRole('button', { name: 'Einladung erneut senden' }),
    ).not.toBeInTheDocument();
    rerender(<UserActions user={{ ...staffUser, status: 'invited' }} actions={noop} />);
    expect(screen.getByRole('button', { name: 'Einladung erneut senden' })).toBeInTheDocument();
  });
});

describe('2FA zurücksetzen', () => {
  it('nur bei eingerichteter 2FA; ruft die Aktion mit der Benutzer-ID', async () => {
    const user = userEvent.setup();
    const resetTotp = vi.fn().mockResolvedValue(ok({ id: 7 }));
    const actions = { update: vi.fn(), remove: vi.fn(), resendInvite: vi.fn(), resetTotp };
    const { rerender } = renderWithIntl(<UserActions user={staffUser} actions={actions} />);
    expect(screen.queryByRole('button', { name: '2FA zurücksetzen' })).not.toBeInTheDocument();
    rerender(<UserActions user={{ ...staffUser, hasTotp: true }} actions={actions} />);
    await user.click(screen.getByRole('button', { name: '2FA zurücksetzen' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '2FA zurücksetzen' }));
    await waitFor(() => expect(resetTotp).toHaveBeenCalledWith({ id: 7 }));
  });
});

describe('Benutzerliste', () => {
  it('Betreiberansicht zeigt Rollen mit Scope und Entra-Hinweis', () => {
    renderWithIntl(<UsersTable users={[staffUser]} emptyText="leer" />);
    const row = screen.getByRole('link', { name: 'Nora Netz' }).closest('tr')!;
    expect(within(row).getByText(/Netzadmin/)).toHaveTextContent('Netzadmin · FRA1');
    expect(within(row).getByText(/Nur lesen/)).toHaveTextContent('Entra');
    expect(within(row).getByText('Betreiber')).toBeInTheDocument();
  });
});

describe('Portal', () => {
  const portalUser = (id: number, over: Partial<UserCustomerDto> = {}): UserCustomerDto => ({
    id,
    email: `u${id}@kunde-a.test`,
    displayName: `Benutzer ${id}`,
    status: 'active',
    lastLoginAt: null,
    roles: [
      {
        role: 'customer_user',
        scope: { type: 'customer', customerId: 1 },
        scopeLabel: 'Kunde A',
        source: 'manual',
      },
    ],
    hasTotp: false,
    ...over,
  });
  const actions = { create: vi.fn(), setRole: vi.fn(), setStatus: vi.fn() };

  it('Rollenwahl bietet nur KA/KB/RO und ändert die Rolle; eigenes Konto ist gesperrt', async () => {
    const user = userEvent.setup();
    const setRole = vi.fn().mockResolvedValue(ok({}));
    renderWithIntl(
      <PortalUsersTable
        users={[portalUser(1), portalUser(2)]}
        customerId={1}
        currentUserId={1}
        actions={{ ...actions, setRole }}
      />,
    );
    const own = screen.getByLabelText('Rolle: Benutzer 1');
    expect(own).toBeDisabled();
    const other = screen.getByLabelText('Rolle: Benutzer 2');
    expect(options(other)).toEqual(['Kunde-Admin', 'Kunde-Benutzer', 'Nur lesen']);
    expect(options(other)).not.toContain('Netzadmin');
    expect(options(other)).not.toContain('Superadmin');
    await user.selectOptions(other, 'customer_admin');
    await waitFor(() => expect(setRole).toHaveBeenCalledOnce());
    expect(setRole.mock.calls[0]![0]).toEqual({ userId: 2, customerId: 1, role: 'customer_admin' });
    // Das eigene Konto lässt sich nicht deaktivieren
    expect(screen.getAllByRole('button', { name: 'Deaktivieren' })).toHaveLength(1);
  });

  it('Einladen sendet Kunde, Rolle und Sprache; der Kunde stammt nicht aus dem Formular', async () => {
    const user = userEvent.setup();
    const create = vi
      .fn()
      .mockResolvedValue(ok({ user: portalUser(9), inviteLink: 'https://ipam.test/invite/xyz' }));
    renderWithIntl(
      <PortalCreateUserDialog
        customerId={5}
        action={create}
        trigger={<button type="button">Einladen</button>}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Einladen' }));
    const dialog = await screen.findByRole('dialog');
    expect(options(within(dialog).getByLabelText(/^Rolle/))).toEqual([
      'Kunde-Admin',
      'Kunde-Benutzer',
      'Nur lesen',
    ]);
    await user.type(within(dialog).getByLabelText(/Anzeigename/), 'Paul Portal');
    await user.type(within(dialog).getByLabelText(/E-Mail-Adresse/), 'paul@kunde-a.test');
    await user.click(within(dialog).getByRole('button', { name: 'Benutzer einladen' }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0]![0]).toEqual({
      email: 'paul@kunde-a.test',
      displayName: 'Paul Portal',
      role: 'customer_user',
      locale: 'de',
      customerId: 5,
    });
    expect(await screen.findByRole('textbox', { name: 'Einladungslink' })).toHaveValue(
      'https://ipam.test/invite/xyz',
    );
  });
});
