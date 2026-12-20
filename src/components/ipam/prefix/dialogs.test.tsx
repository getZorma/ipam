import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import { CreateContainerDialog } from './create-container-dialog';
import { NextFreeDialog } from './next-free-dialog';
import { SplitDialog } from './split-dialog';
import { actionMocks, fra, sites } from './test-fixtures';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

describe('CreateContainerDialog', () => {
  it('prüft das CIDR im Browser und ruft die Action nicht mit ungültigen Daten', async () => {
    const user = userEvent.setup();
    const actions = actionMocks();
    renderWithIntl(
      <CreateContainerDialog
        open
        onOpenChange={() => {}}
        sites={sites}
        action={actions.createContainer}
      />,
    );
    await user.type(screen.getByLabelText(/Netzbereich/), '10.1.0.1/24');
    await user.click(screen.getByRole('button', { name: 'Container anlegen' }));
    expect(await screen.findByText(/Ungültiger Netzbereich/)).toBeInTheDocument();
    expect(actions.createContainer).not.toHaveBeenCalled();
  });

  it('sendet kanonisches CIDR, Standort und Status', async () => {
    const user = userEvent.setup();
    const actions = actionMocks();
    const onOpenChange = vi.fn();
    renderWithIntl(
      <CreateContainerDialog
        open
        onOpenChange={onOpenChange}
        sites={sites}
        action={actions.createContainer}
      />,
    );
    await user.type(screen.getByLabelText(/Netzbereich/), '2001:DB8:0::/48');
    await user.type(screen.getByLabelText(/^Name/), 'Doku');
    await user.selectOptions(screen.getByLabelText('Standort'), '2');
    await user.selectOptions(screen.getByLabelText('Status'), 'reserved');
    await user.click(screen.getByRole('button', { name: 'Container anlegen' }));
    await waitFor(() => expect(actions.createContainer).toHaveBeenCalled());
    expect(actions.createContainer).toHaveBeenCalledWith({
      cidr: '2001:db8::/48',
      name: 'Doku',
      description: null,
      siteId: 2,
      status: 'reserved',
      internalNote: null,
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('zeigt Serverfehler (Überschneidung) formularweit', async () => {
    const user = userEvent.setup();
    const actions = actionMocks();
    actions.createContainer.mockResolvedValue({
      ok: false,
      error: { type: 't', title: 'x', status: 409, code: 'prefix_overlap' },
    });
    renderWithIntl(
      <CreateContainerDialog
        open
        onOpenChange={() => {}}
        sites={sites}
        action={actions.createContainer}
      />,
    );
    await user.type(screen.getByLabelText(/Netzbereich/), '10.0.0.0/8');
    await user.click(screen.getByRole('button', { name: 'Container anlegen' }));
    expect(await screen.findByTestId('form-root-error')).toHaveTextContent('überschneidet sich');
  });
});

describe('NextFreeDialog', () => {
  const setup = (canAllocate = true) => {
    const actions = actionMocks();
    renderWithIntl(
      <NextFreeDialog
        open
        onOpenChange={() => {}}
        container={fra}
        sites={sites}
        actions={actions}
        canAllocate={canAllocate}
      />,
    );
    return actions;
  };

  it('zeigt die Vorschau freier Blöcke', async () => {
    const user = userEvent.setup();
    const actions = setup();
    await user.clear(screen.getByLabelText('Anzahl'));
    await user.type(screen.getByLabelText('Anzahl'), '2');
    await user.click(screen.getByRole('button', { name: 'Vorschau berechnen' }));
    expect(actions.nextFree).toHaveBeenCalledWith({
      containerId: 2,
      prefixLen: 24,
      count: 2,
      strategy: 'first_fit',
    });
    expect(await screen.findByText('10.1.4.0/24')).toBeInTheDocument();
    expect(screen.getByText('10.1.5.0/24')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('weist Präfixlängen außerhalb des Containers ab', async () => {
    const user = userEvent.setup();
    setup();
    await user.clear(screen.getByLabelText('Präfixlänge'));
    await user.type(screen.getByLabelText('Präfixlänge'), '16');
    expect(screen.getByRole('button', { name: 'Vorschau berechnen' })).toBeDisabled();
    expect(screen.getByLabelText('Präfixlänge')).toHaveAttribute('aria-invalid', 'true');
  });

  it('teilt einen ausgewählten Block zu und verlinkt das neue Netz', async () => {
    const user = userEvent.setup();
    const actions = setup();
    await user.click(screen.getByRole('button', { name: 'Vorschau berechnen' }));
    await user.click(await screen.findByRole('button', { name: /Auswählen 10\.1\.4\.0\/24/ }));
    await user.type(screen.getByLabelText('Name des Netzes'), 'Kamera');
    await user.click(screen.getByRole('button', { name: 'Zuteilen' }));
    await waitFor(() => expect(actions.allocate).toHaveBeenCalled());
    expect(actions.allocate).toHaveBeenCalledWith({
      containerId: 2,
      prefixLen: 24,
      strategy: 'first_fit',
      name: 'Kamera',
      description: null,
      siteId: 1,
    });
    expect(await screen.findByRole('link', { name: 'Netz öffnen' })).toHaveAttribute(
      'href',
      '/networks/77',
    );
  });

  it('zeigt „keine Blöcke frei“ und Fehler (prefix_exhausted) beim Zuteilen', async () => {
    const user = userEvent.setup();
    const actions = setup();
    actions.nextFree.mockResolvedValueOnce({ ok: true, data: [] });
    await user.click(screen.getByRole('button', { name: 'Vorschau berechnen' }));
    expect(await screen.findByText('Kein passender Block frei.')).toBeInTheDocument();

    actions.allocate.mockResolvedValue({
      ok: false,
      error: { type: 't', title: 'x', status: 409, code: 'prefix_exhausted' },
    });
    await user.click(screen.getByRole('button', { name: 'Vorschau berechnen' }));
    await user.click(await screen.findByRole('button', { name: /Auswählen 10\.1\.4\.0\/24/ }));
    await user.click(screen.getByRole('button', { name: 'Zuteilen' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('kein passender Block mehr frei');
  });

  it('ohne Recht prefix.allocate gibt es nur die Vorschau', async () => {
    const user = userEvent.setup();
    setup(false);
    await user.click(screen.getByRole('button', { name: 'Vorschau berechnen' }));
    expect(await screen.findByText('10.1.4.0/24')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Auswählen/ })).not.toBeInTheDocument();
  });
});

describe('SplitDialog', () => {
  const setup = () => {
    const actions = actionMocks();
    const onOpenChange = vi.fn();
    renderWithIntl(
      <SplitDialog open onOpenChange={onOpenChange} prefix={fra} split={actions.split} />,
    );
    return { actions, onOpenChange };
  };

  it('schaltet „Aufteilen“ erst nach einem Probelauf frei', async () => {
    const user = userEvent.setup();
    const { actions } = setup();
    expect(screen.getByRole('button', { name: 'Aufteilen' })).toBeDisabled();
    await user.clear(screen.getByLabelText('Neue Präfixlänge'));
    await user.type(screen.getByLabelText('Neue Präfixlänge'), '24');
    await user.click(screen.getByRole('button', { name: 'Probelauf' }));
    expect(actions.split).toHaveBeenCalledWith({ id: 2, prefixLen: 24, dryRun: true, version: 3 });
    expect(await screen.findByTestId('split-preview')).toHaveTextContent(
      '2 Kinder würden angelegt',
    );
    expect(screen.getByText('Keine Konflikte')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Aufteilen' })).toBeEnabled();

    // Eine andere Länge macht den Probelauf ungültig.
    await user.clear(screen.getByLabelText('Neue Präfixlänge'));
    await user.type(screen.getByLabelText('Neue Präfixlänge'), '25');
    expect(screen.getByRole('button', { name: 'Aufteilen' })).toBeDisabled();
  });

  it('listet Konflikte und sperrt das Aufteilen', async () => {
    const user = userEvent.setup();
    const { actions } = setup();
    actions.split.mockResolvedValue({
      ok: true,
      data: {
        applied: false,
        children: ['10.1.0.0/24'],
        conflicts: [
          { address: '10.1.1.0', child: '10.1.1.0/24', reason: 'network' },
          { address: '10.1.1.255', child: '10.1.1.0/24', reason: 'broadcast' },
        ],
      },
    });
    await user.clear(screen.getByLabelText('Neue Präfixlänge'));
    await user.type(screen.getByLabelText('Neue Präfixlänge'), '24');
    await user.click(screen.getByRole('button', { name: 'Probelauf' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Netzadresse von 10.1.1.0/24');
    expect(alert).toHaveTextContent('Broadcastadresse von 10.1.1.0/24');
    expect(screen.getByRole('button', { name: 'Aufteilen' })).toBeDisabled();
  });

  it('lehnt mehr als 1024 Kinder schon im Browser ab', async () => {
    const user = userEvent.setup();
    const { actions } = setup();
    await user.clear(screen.getByLabelText('Neue Präfixlänge'));
    await user.type(screen.getByLabelText('Neue Präfixlänge'), '28'); // /16 → /28 = 4096
    expect(screen.getByRole('alert')).toHaveTextContent('4.096 Kinder');
    expect(screen.getByRole('button', { name: 'Probelauf' })).toBeDisabled();
    expect(actions.split).not.toHaveBeenCalled();
  });

  it('führt das Aufteilen mit dryRun=false aus und schließt', async () => {
    const user = userEvent.setup();
    const { actions, onOpenChange } = setup();
    await user.clear(screen.getByLabelText('Neue Präfixlänge'));
    await user.type(screen.getByLabelText('Neue Präfixlänge'), '24');
    await user.click(screen.getByRole('button', { name: 'Probelauf' }));
    await screen.findByTestId('split-preview');
    actions.split.mockResolvedValueOnce({
      ok: true,
      data: { applied: true, children: ['10.1.0.0/24'], conflicts: [] },
    });
    await user.click(screen.getByRole('button', { name: 'Aufteilen' }));
    await waitFor(() =>
      expect(actions.split).toHaveBeenLastCalledWith({
        id: 2,
        prefixLen: 24,
        dryRun: false,
        version: 3,
      }),
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
