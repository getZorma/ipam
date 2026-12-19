import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import { ContainerToolbar } from './container-toolbar';
import { FreeBlocks } from './free-blocks';
import { PrefixChildrenTable } from './prefix-children-table';
import { TrashTable } from './trash-table';
import {
  actionMocks,
  allCapabilities,
  fra,
  networkA,
  readOnlyCapabilities,
  sites,
} from './test-fixtures';

const push = vi.fn();
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push }) }));
vi.mock('sonner', () => ({ toast }));

describe('ContainerToolbar – Aktionen nach Recht', () => {
  const render = (capabilities = allCapabilities) =>
    renderWithIntl(
      <ContainerToolbar
        prefix={fra}
        capabilities={capabilities}
        sites={sites}
        actions={actionMocks()}
      />,
    );

  it('zeigt mit allen Rechten alle Aktionen; „Netz anlegen“ verlinkt nach /networks/new', () => {
    render();
    expect(screen.getByRole('button', { name: 'Container anlegen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nächstes freies Netz' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Aufteilen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'In den Papierkorb' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Netz anlegen' })).toHaveAttribute(
      'href',
      '/networks/new?parent=2',
    );
  });

  it('blendet ohne prefix.write/prefix.allocate alles außer der Vorschau aus', () => {
    render(readOnlyCapabilities);
    expect(screen.getByRole('button', { name: 'Nächstes freies Netz' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Container anlegen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Aufteilen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'In den Papierkorb' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Netz anlegen' })).not.toBeInTheDocument();
  });

  it('ohne jedes Recht bleibt die Leiste leer', () => {
    render({ canWrite: false, canAllocate: false, canNextFree: false, canCreateNetwork: false });
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('löscht nach Bestätigung mit der aktuellen Version und kehrt zur Liste zurück', async () => {
    const user = userEvent.setup();
    const actions = actionMocks();
    renderWithIntl(
      <ContainerToolbar
        prefix={fra}
        capabilities={allCapabilities}
        sites={sites}
        actions={actions}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'In den Papierkorb' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Untergeordnete Prefixe rücken eine Ebene auf',
    );
    const dialog = screen.getByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'In den Papierkorb' }));
    await waitFor(() => expect(actions.remove).toHaveBeenCalledWith({ id: 2, version: 3 }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/prefixes'));
  });
});

describe('FreeBlocks', () => {
  const blocks = [
    { cidr: '10.1.4.0/22', prefixLen: 22, size: '1024' },
    { cidr: '2001:db8:2::/47', prefixLen: 47, size: '36893488147419103232' },
  ];
  it('zeigt Blöcke mit Größe und Link nach /networks/new', () => {
    renderWithIntl(<FreeBlocks blocks={blocks} canCreateNetwork />);
    expect(screen.getByText('1.024 Adressen')).toBeInTheDocument();
    expect(screen.getByText('2^65 Adressen')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Netz anlegen 10.1.4.0/22' })).toHaveAttribute(
      'href',
      '/networks/new?cidr=10.1.4.0%2F22',
    );
  });
  it('blendet „Netz anlegen“ ohne Recht aus und meldet leere/fehlerhafte Berechnung', () => {
    const { rerender } = renderWithIntl(<FreeBlocks blocks={blocks} canCreateNetwork={false} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    rerender(<FreeBlocks blocks={[]} canCreateNetwork />);
    expect(screen.getByText('Der Container ist vollständig vergeben.')).toBeInTheDocument();
    rerender(<FreeBlocks blocks={[]} canCreateNetwork failed />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});

describe('PrefixChildrenTable', () => {
  it('listet Kinder und verlinkt Netze auf die Adresspflege', () => {
    renderWithIntl(<PrefixChildrenTable rows={[networkA, fra]} />);
    expect(screen.getByRole('link', { name: '10.1.1.0/24' })).toHaveAttribute(
      'href',
      '/networks/4',
    );
    expect(screen.getByRole('link', { name: '10.1.0.0/16' })).toHaveAttribute(
      'href',
      '/prefixes/2',
    );
  });
  it('zeigt einen Leerzustand mit Aktion', () => {
    renderWithIntl(<PrefixChildrenTable rows={[]} emptyAction={<button>Los</button>} />);
    expect(screen.getByText('Dieser Container ist leer.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Los' })).toBeInTheDocument();
  });
});

describe('TrashTable', () => {
  const deleted = { ...networkA, deletedAt: '2026-12-15T10:12:00.000Z' };

  it('stellt wieder her und weist auf Gateway-Vorschläge hin', async () => {
    const user = userEvent.setup();
    const actions = actionMocks();
    actions.restore.mockResolvedValue({
      ok: true,
      data: { prefix: deleted, suggestedGateways: [{ address: '10.1.1.1' }] },
    });
    renderWithIntl(<TrashTable rows={[deleted]} restore={actions.restore} canRestore />);
    expect(screen.getByText(/15\.12\.2026|15\. Dez/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Wiederherstellen 10.1.1.0/24' }));
    await waitFor(() => expect(actions.restore).toHaveBeenCalledWith({ id: 4 }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        '10.1.1.0/24 wiederhergestellt',
        expect.objectContaining({ description: expect.stringContaining('1 Gateway-Vorschlag') }),
      ),
    );
  });

  it('zeigt Überschneidungsfehler beim Wiederherstellen', async () => {
    const user = userEvent.setup();
    const actions = actionMocks();
    actions.restore.mockResolvedValue({
      ok: false,
      error: { type: 't', title: 'x', status: 409, code: 'prefix_overlap' },
    });
    renderWithIntl(<TrashTable rows={[deleted]} restore={actions.restore} canRestore />);
    await user.click(screen.getByRole('button', { name: /Wiederherstellen/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Der Prefix überschneidet sich mit einem bestehenden.',
        expect.anything(),
      ),
    );
  });

  it('ohne Recht gibt es keine Aktionsspalte; leer zeigt den Leerzustand', () => {
    const { rerender } = renderWithIntl(
      <TrashTable rows={[deleted]} restore={vi.fn()} canRestore={false} />,
    );
    expect(screen.queryByRole('button', { name: /Wiederherstellen/ })).not.toBeInTheDocument();
    rerender(<TrashTable rows={[]} restore={vi.fn()} canRestore />);
    expect(screen.getByText('Der Papierkorb ist leer')).toBeInTheDocument();
  });
});
