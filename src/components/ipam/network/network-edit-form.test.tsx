import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/components/ipam/address/test-utils';
import type { Outcome } from '@/components/ipam/address/types';
import type { CreateNetworkInput, EditNetworkPreviewDto } from '@/server/contracts/networks';
import type { ActionResult } from '@/server/contracts/problem';
import { mockNetwork } from '@/components/ipam/address/test-fixtures';
import { valuesFromNetwork } from './form-state';
import { type EditSubmitInput, NetworkEditForm, type PreviewInput } from './network-edit-form';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push }),
}));

const sites = [{ id: 1, code: 'FRA1', name: 'Frankfurt 1' }];
const vlans = { 1: [{ id: 1, vid: 103, name: 'Shared' }] };

const ok = <T,>(value: T): Outcome<T> => ({ ok: true, data: { value, mock: false } });
const fail = (code: string, extra: object = {}): ActionResult<never> => ({
  ok: false,
  error: {
    type: `urn:zorma-ipam:problem:${code}`,
    title: code,
    status: 409,
    code: code as never,
    ...extra,
  },
});

const gatewayPreview: EditNetworkPreviewDto = {
  fields: [],
  gateways: [
    {
      change: 'added',
      address: '10.1.3.254',
      before: null,
      after: {
        address: '10.1.3.254',
        role: 'primary',
        groupNo: null,
        priority: null,
        device: null,
        isDefaultRoute: false,
        note: null,
      },
    },
  ],
  dhcpRangesChanged: false,
  dnsChanged: false,
  gatewaysChanged: true,
  requiresReauth: true,
  conflicts: [],
  warnings: [],
  committable: true,
};

function setup(overrides: Partial<Parameters<typeof NetworkEditForm>[0]> = {}) {
  const onPreview = vi.fn(async (_input: PreviewInput) => ok(gatewayPreview));
  const onEdit = vi.fn(async (_input: EditSubmitInput) => ok({ id: 6 }));
  renderWithIntl(
    <NetworkEditForm
      mode="edit"
      initial={valuesFromNetwork(mockNetwork)}
      networkId={6}
      version={mockNetwork.prefix.version}
      sites={sites}
      vlansBySite={vlans}
      canEditGateways
      cancelHref="/networks/6"
      onPreview={onPreview}
      onEdit={onEdit}
      {...overrides}
    />,
  );
  return { onPreview, onEdit };
}

beforeEach(() => push.mockClear());

describe('NetworkEditForm', () => {
  it('führt von Formular über Prüfseite mit Differenz zum Speichern mit Begründung', async () => {
    const { onPreview, onEdit } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Gateway hinzufügen' }));
    const rows = screen.getAllByTestId('gateway-row');
    await userEvent.type(within(rows[3]!).getByLabelText('Adresse'), '10.1.3.254');
    await userEvent.click(screen.getByRole('button', { name: 'Weiter zur Prüfung' }));

    await waitFor(() => expect(onPreview).toHaveBeenCalledOnce());
    expect(onPreview.mock.calls[0]![0]).toMatchObject({ id: 6, version: 1 });
    expect(onPreview.mock.calls[0]![0]).not.toHaveProperty('reason');
    expect(await screen.findByTestId('network-diff')).toBeInTheDocument();
    expect(screen.getByTestId('diff-gateways')).toHaveTextContent('10.1.3.254');

    // Ohne Begründung ist Speichern gesperrt (Pflichtfeld)
    const save = screen.getByRole('button', { name: 'Änderungen speichern' });
    expect(save).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/Begründung/), 'Neues Gateway nach Umbau');
    expect(save).toBeEnabled();
    await userEvent.click(save);

    await waitFor(() => expect(onEdit).toHaveBeenCalledOnce());
    expect(onEdit.mock.calls[0]![0]).toMatchObject({
      id: 6,
      version: 1,
      reason: 'Neues Gateway nach Umbau',
      removedGatewayMode: 'reserve',
    });
    expect(onEdit.mock.calls[0]![0].settings.gateways).toHaveLength(4);
    await waitFor(() => expect(push).toHaveBeenCalledWith('/networks/6'));
  });

  it('bleibt bei ungültiger Gateway-Adresse im Formular und zeigt den Fehler an der Zeile', async () => {
    const { onPreview } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Gateway hinzufügen' }));
    await userEvent.type(
      within(screen.getAllByTestId('gateway-row')[3]!).getByLabelText('Adresse'),
      'abc',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Weiter zur Prüfung' }));
    expect(await screen.findByText('Keine gültige IP-Adresse.')).toBeInTheDocument();
    expect(onPreview).not.toHaveBeenCalled();
  });

  it('öffnet bei reauth_required den Step-up-Dialog und wiederholt das Speichern', async () => {
    let calls = 0;
    const onEdit = vi.fn(async (_input: EditSubmitInput) => {
      calls += 1;
      return calls === 1
        ? fail('reauth_required', { status: 401, details: { maxAgeMinutes: 15 } })
        : ok({ id: 6 });
    });
    const listener = vi.fn((event: Event) => {
      const { detail } = event as CustomEvent<{
        claim: () => void;
        resolve: (ok: boolean) => void;
        maxAgeMinutes: number;
      }>;
      expect(detail.maxAgeMinutes).toBe(15);
      detail.claim();
      detail.resolve(true);
    });
    window.addEventListener('ipam:reauth-required', listener);
    setup({ onEdit: onEdit as never });
    await userEvent.click(screen.getByRole('button', { name: 'Weiter zur Prüfung' }));
    await userEvent.type(await screen.findByLabelText(/Begründung/), 'Wartungsfenster 12/2026');
    await userEvent.click(screen.getByRole('button', { name: 'Änderungen speichern' }));
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(2));
    expect(listener).toHaveBeenCalledOnce();
    await waitFor(() => expect(push).toHaveBeenCalledWith('/networks/6'));
    window.removeEventListener('ipam:reauth-required', listener);
  });

  it('verlangt für belegte Zieladressen die Bestätigung der Übernahme', async () => {
    const withConflict: EditNetworkPreviewDto = {
      ...gatewayPreview,
      committable: false,
      conflicts: [
        {
          address: '10.1.3.254',
          code: 'occupied',
          existing: { id: 9, status: 'assigned', hostname: 'drucker' },
          resolvable: true,
        },
      ],
    };
    const { onEdit } = setup({ onPreview: vi.fn(async () => ok(withConflict)) as never });
    await userEvent.click(screen.getByRole('button', { name: 'Weiter zur Prüfung' }));
    await userEvent.type(await screen.findByLabelText(/Begründung/), 'Übernahme bestätigt');
    const save = screen.getByRole('button', { name: 'Änderungen speichern' });
    expect(save).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: /10\.1\.3\.254/ }));
    expect(save).toBeEnabled();
    await userEvent.click(save);
    await waitFor(() => expect(onEdit).toHaveBeenCalledOnce());
    expect(onEdit.mock.calls[0]![0].confirmTakeover).toEqual(['10.1.3.254']);
  });

  it('übernimmt Konflikte aus der Server-Antwort gateway_conflict', async () => {
    const conflict = { address: '10.1.3.254', code: 'customer_assigned', resolvable: false };
    const onEdit = vi.fn(async () =>
      fail('gateway_conflict', { details: { conflicts: [conflict] } }),
    );
    setup({ onEdit: onEdit as never });
    await userEvent.click(screen.getByRole('button', { name: 'Weiter zur Prüfung' }));
    await userEvent.type(await screen.findByLabelText(/Begründung/), 'Versuch trotz Konflikt');
    await userEvent.click(screen.getByRole('button', { name: 'Änderungen speichern' }));
    expect(await screen.findByTestId('conflict-list')).toHaveTextContent('einem Kunden zugewiesen');
    expect(screen.getByRole('button', { name: 'Änderungen speichern' })).toBeDisabled();
  });

  it('sperrt den Gateway-Editor ohne Recht network.gateways', () => {
    setup({ canEditGateways: false });
    expect(screen.getByText(/fehlt das Recht, Gateways/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Gateway hinzufügen' })).toBeDisabled();
  });

  it('Anlegen: ohne Gateways ist keine Begründung nötig', async () => {
    const onCreate = vi.fn(async (_input: CreateNetworkInput) => ok({ id: 77 }));
    renderWithIntl(
      <NetworkEditForm
        mode="create"
        initial={{
          ...valuesFromNetwork(mockNetwork),
          cidr: '10.9.0.0/24',
          gateways: [],
          name: 'Neu',
        }}
        sites={sites}
        vlansBySite={vlans}
        canEditGateways
        cancelHref="/prefixes"
        onCreate={onCreate}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Weiter zur Prüfung' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Netz anlegen' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
    expect(onCreate.mock.calls[0]![0]).toMatchObject({ cidr: '10.9.0.0/24', name: 'Neu' });
    await waitFor(() => expect(push).toHaveBeenCalledWith('/networks/77'));
  });
});
