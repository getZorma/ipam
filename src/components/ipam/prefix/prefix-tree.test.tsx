import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import { PrefixTree } from './prefix-tree';
import { PrefixUsage } from './prefix-usage';
import { docV6, emptyContainer, fra, networkA, networkV6, rfc1918 } from './test-fixtures';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

describe('PrefixTree', () => {
  it('zeigt die oberste Ebene mit Art, Name und Auslastung', () => {
    renderWithIntl(<PrefixTree roots={[rfc1918, docV6]} loadChildren={vi.fn()} />);
    expect(screen.getByRole('link', { name: '10.0.0.0/8' })).toHaveAttribute('href', '/prefixes/1');
    expect(screen.getByText('RFC1918')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '10.0.0.0/8 aufklappen' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('lädt Kinder erst beim Aufklappen nach – und nur einmal', async () => {
    const user = userEvent.setup();
    const loadChildren = vi.fn().mockResolvedValue({ ok: true, data: [fra] });
    renderWithIntl(
      <PrefixTree roots={[rfc1918]} loadChildren={loadChildren} family={4} siteId={1} />,
    );
    expect(loadChildren).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '10.0.0.0/8 aufklappen' }));
    expect(loadChildren).toHaveBeenCalledWith({ parentId: 1, family: 4, siteId: 1 });
    expect(await screen.findByRole('link', { name: '10.1.0.0/16' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '10.0.0.0/8 zuklappen' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );

    await user.click(screen.getByRole('button', { name: '10.0.0.0/8 zuklappen' }));
    expect(screen.queryByRole('link', { name: '10.1.0.0/16' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '10.0.0.0/8 aufklappen' }));
    expect(loadChildren).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: '10.1.0.0/16' })).toBeInTheDocument();
  });

  it('verlinkt Netze auf die Adresspflege und Container auf die Container-Seite', async () => {
    const user = userEvent.setup();
    const loadChildren = vi.fn().mockResolvedValue({ ok: true, data: [networkA] });
    renderWithIntl(<PrefixTree roots={[fra]} loadChildren={loadChildren} />);
    await user.click(screen.getByRole('button', { name: '10.1.0.0/16 aufklappen' }));
    expect(await screen.findByRole('link', { name: '10.1.1.0/24' })).toHaveAttribute(
      'href',
      '/networks/4',
    );
    expect(screen.getByRole('link', { name: '10.1.0.0/16' })).toHaveAttribute(
      'href',
      '/prefixes/2',
    );
    // Netze haben keinen Aufklapp-Knopf
    expect(screen.queryByRole('button', { name: /10\.1\.1\.0\/24/ })).not.toBeInTheDocument();
  });

  it('meldet Ladefehler und lässt erneutes Aufklappen zu', async () => {
    const user = userEvent.setup();
    const loadChildren = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { type: 't', title: 'x', status: 500, code: 'internal' },
      })
      .mockResolvedValueOnce({ ok: true, data: [fra] });
    renderWithIntl(<PrefixTree roots={[rfc1918]} loadChildren={loadChildren} />);
    await user.click(screen.getByRole('button', { name: '10.0.0.0/8 aufklappen' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('konnten nicht geladen werden');
    await user.click(screen.getByRole('button', { name: '10.0.0.0/8 zuklappen' }));
    await user.click(screen.getByRole('button', { name: '10.0.0.0/8 aufklappen' }));
    expect(await screen.findByRole('link', { name: '10.1.0.0/16' })).toBeInTheDocument();
    expect(loadChildren).toHaveBeenCalledTimes(2);
  });

  it('zeigt ohne Treffer den Leerzustand mit Aktion bzw. Filtertext', () => {
    const { rerender } = renderWithIntl(
      <PrefixTree
        roots={[]}
        loadChildren={vi.fn()}
        emptyAction={<button>Container anlegen</button>}
      />,
    );
    expect(screen.getByText('Noch keine Prefixe')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Container anlegen' })).toBeInTheDocument();
    rerender(
      <PrefixTree
        roots={[]}
        loadChildren={vi.fn()}
        filtered
        emptyAction={<button>Container anlegen</button>}
      />,
    );
    expect(screen.getByText('Keine Prefixe für diesen Filter')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Container anlegen' })).not.toBeInTheDocument();
  });

  it('leere Container haben keinen Aufklapp-Knopf', () => {
    renderWithIntl(<PrefixTree roots={[emptyContainer]} loadChildren={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /aufklappen/ })).not.toBeInTheDocument();
  });

  it('zeigt „Keine untergeordneten Prefixe“ bei leerem Ergebnis', async () => {
    const user = userEvent.setup();
    renderWithIntl(
      <PrefixTree
        roots={[rfc1918]}
        loadChildren={vi.fn().mockResolvedValue({ ok: true, data: [] })}
      />,
    );
    await user.click(screen.getByRole('button', { name: '10.0.0.0/8 aufklappen' }));
    await waitFor(() =>
      expect(screen.getByText('Keine untergeordneten Prefixe')).toBeInTheDocument(),
    );
  });
});

describe('PrefixUsage', () => {
  it('zeigt bei IPv4 Balken und Prozentwert; ab 90 % ist er kritisch', () => {
    renderWithIntl(<PrefixUsage usage={fra.usage} family={4} />);
    const bar = screen.getByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '90.4');
    expect(screen.getByText(/90,4/)).toBeInTheDocument();
  });

  it('zeigt bei IPv6-Netzen nur die Anzahl, nie einen Prozentwert', () => {
    renderWithIntl(<PrefixUsage usage={networkV6.usage} family={6} />);
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
    expect(screen.getByText('12 Adressen belegt')).toBeInTheDocument();
  });

  it('zeigt bei IPv6-Containern „n von m /64-Netzen“ ohne Prozentwert', () => {
    renderWithIntl(
      <PrefixUsage
        usage={{ unit: 'children', used: '1', total: '4294967296', percent: 12 }}
        family={6}
      />,
    );
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
    expect(screen.getByText(/1 von 2\^32 \/64-Netzen vergeben/)).toBeInTheDocument();
  });

  it('ohne Daten erscheint ein Strich', () => {
    renderWithIntl(<PrefixUsage usage={undefined} family={4} />);
    expect(screen.getByText('–')).toBeInTheDocument();
  });
});
