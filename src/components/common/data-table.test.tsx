import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import {
  type DataTableColumn,
  DataTable,
  type RowSelectionState,
  createDataTableColumns,
} from './data-table';

interface Row {
  id: string;
  cidr: string;
  name: string;
  used: number;
  locked?: boolean;
}

const rows: Row[] = [
  { id: 'a', cidr: '10.0.2.0/24', name: 'Beta', used: 20 },
  { id: 'b', cidr: '10.0.1.0/24', name: 'Alpha', used: 5 },
  { id: 'c', cidr: '10.0.3.0/24', name: 'Gamma', used: 99, locked: true },
];

const col = createDataTableColumns<Row>();
const columns: DataTableColumn<Row>[] = col.columns([
  col.accessor('cidr', {
    header: 'Netz',
    cell: (c) => <span className="ip-text">{c.getValue()}</span>,
  }),
  col.accessor('name', { header: 'Name' }),
  col.accessor('used', { header: 'Belegt', meta: { align: 'end' } }),
]);

const dataRows = (container: HTMLElement) =>
  within(container.querySelector('tbody')!).getAllByRole('row');

describe('DataTable', () => {
  it('rendert Spalten und Zeilen mit zugänglichem Namen', () => {
    renderWithIntl(
      <DataTable data={rows} columns={columns} getRowId={(r) => r.id} caption="Netze" />,
    );
    const table = screen.getByRole('table', { name: 'Netze' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Netz', 'Name', 'Belegt']);
    expect(within(table).getByText('10.0.1.0/24')).toBeInTheDocument();
    expect(screen.getByText('3 Einträge geladen')).toBeInTheDocument();
  });

  it('sortiert die geladenen Zeilen per Kopfzeile und setzt aria-sort', async () => {
    const user = userEvent.setup();
    const { container } = renderWithIntl(
      <DataTable data={rows} columns={columns} getRowId={(r) => r.id} caption="Netze" />,
    );
    const header = screen.getByRole('columnheader', { name: /Name/ });
    await user.click(within(header).getByRole('button'));
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    expect(dataRows(container).map((r) => within(r).getAllByRole('cell')[1]!.textContent)).toEqual([
      'Alpha',
      'Beta',
      'Gamma',
    ]);
    await user.click(within(header).getByRole('button'));
    expect(header).toHaveAttribute('aria-sort', 'descending');
    expect(dataRows(container)[0]).toHaveTextContent('Gamma');
  });

  it('zeigt den Leerzustand, den Ladezustand und Fehler', () => {
    const { rerender } = renderWithIntl(
      <DataTable data={[]} columns={columns} getRowId={(r) => r.id} caption="Netze" />,
    );
    expect(screen.getByTestId('empty-state')).toHaveTextContent('Keine Einträge');
    rerender(
      <DataTable data={[]} columns={columns} getRowId={(r) => r.id} caption="Netze" isLoading />,
    );
    expect(screen.getByTestId('loading-state')).toBeInTheDocument();
    rerender(
      <DataTable
        data={[]}
        columns={columns}
        getRowId={(r) => r.id}
        caption="Netze"
        error={{
          type: 'urn:zorma-ipam:problem:forbidden',
          title: 'Nicht erlaubt',
          status: 403,
          code: 'forbidden',
          instance: 'req-1',
        }}
      />,
    );
    expect(screen.getByTestId('error-state')).toHaveTextContent(
      'Dafür fehlt Ihnen die Berechtigung.',
    );
    expect(screen.getByTestId('error-state')).toHaveTextContent('req-1');
  });

  it('lädt per Keyset-Paginierung weitere Zeilen nach', async () => {
    const user = userEvent.setup();
    const onLoadMore = vi.fn();
    const { rerender } = renderWithIntl(
      <DataTable
        data={rows}
        columns={columns}
        getRowId={(r) => r.id}
        caption="Netze"
        pagination={{ hasMore: true, onLoadMore }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Weitere laden' }));
    expect(onLoadMore).toHaveBeenCalledOnce();
    rerender(
      <DataTable
        data={rows}
        columns={columns}
        getRowId={(r) => r.id}
        caption="Netze"
        pagination={{ hasMore: true, loading: true, onLoadMore }}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Weitere laden' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Lädt weitere');
    rerender(
      <DataTable
        data={rows}
        columns={columns}
        getRowId={(r) => r.id}
        caption="Netze"
        pagination={{ hasMore: false, onLoadMore }}
      />,
    );
    expect(screen.getByText('Ende der Liste')).toBeInTheDocument();
  });

  it('unterstützt Mehrfachauswahl samt „alle auswählen“ und sperrbaren Zeilen', async () => {
    const user = userEvent.setup();
    const seen: RowSelectionState[] = [];
    function Harness() {
      const [value, setValue] = useState<RowSelectionState>({});
      return (
        <DataTable
          data={rows}
          columns={columns}
          getRowId={(r) => r.id}
          caption="Netze"
          isRowSelectable={(r) => !r.locked}
          selection={{
            value,
            onChange: (next) => {
              seen.push(next);
              setValue(next);
            },
          }}
        />
      );
    }
    renderWithIntl(<Harness />);
    const boxes = screen.getAllByRole('checkbox', { name: 'Zeile auswählen' });
    expect(boxes).toHaveLength(3);
    expect(boxes[2]).toBeDisabled(); // Gateway-/gesperrte Zeile
    await user.click(boxes[0]!);
    expect(screen.getByText('1 ausgewählt')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Alle sichtbaren Zeilen auswählen' }));
    expect(Object.keys(seen.at(-1)!).sort()).toEqual(['a', 'b']);
  });

  it('aktiviert Zeilen per Klick und Tastatur, aber nicht über Links in Zellen', async () => {
    const user = userEvent.setup();
    const onRowActivate = vi.fn();
    const linkColumns: DataTableColumn<Row>[] = col.columns([
      col.accessor('cidr', { header: 'Netz', cell: (c) => <a href="/x">{c.getValue()}</a> }),
      col.accessor('name', { header: 'Name' }),
    ]);
    renderWithIntl(
      <DataTable
        data={rows}
        columns={linkColumns}
        getRowId={(r) => r.id}
        caption="Netze"
        onRowActivate={onRowActivate}
      />,
    );
    await user.click(screen.getByText('Beta'));
    expect(onRowActivate).toHaveBeenCalledWith(rows[0]);
    onRowActivate.mockClear();
    const link = screen.getByRole('link', { name: '10.0.2.0/24' });
    link.addEventListener('click', (e) => e.preventDefault());
    await user.click(link);
    expect(onRowActivate).not.toHaveBeenCalled();
    const row = screen.getByText('Alpha').closest('tr')!;
    row.focus();
    await user.keyboard('{Enter}');
    expect(onRowActivate).toHaveBeenCalledWith(rows[1]);
  });

  describe('virtualisiert', () => {
    const many: Row[] = Array.from({ length: 5000 }, (_, i) => ({
      id: String(i),
      cidr: `10.${i >> 8}.${i & 255}.0/24`,
      name: `Netz ${i}`,
      used: i % 100,
    }));
    let clientHeight: PropertyDescriptor | undefined;
    let clientWidth: PropertyDescriptor | undefined;
    beforeEach(() => {
      clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
      clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
        configurable: true,
        value: 340,
      });
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        configurable: true,
        value: 800,
      });
    });
    afterEach(() => {
      if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
      if (clientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidth);
    });

    it('rendert nur den sichtbaren Ausschnitt von 5000 Zeilen', async () => {
      const { container } = renderWithIntl(
        <DataTable
          data={many}
          columns={columns}
          getRowId={(r) => r.id}
          caption="Adressen"
          virtualized={{ height: 340, rowHeight: 34 }}
        />,
      );
      const rendered = container.querySelectorAll('tbody tr[data-index]').length;
      expect(rendered).toBeGreaterThan(0);
      expect(rendered).toBeLessThan(60);
      expect(screen.getByText('Netz 0')).toBeInTheDocument();
      expect(screen.queryByText('Netz 4999')).not.toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Adressen' })).toHaveAttribute('tabindex', '0');
      expect(screen.getByText(/^5\.000 Einträge geladen$/)).toBeInTheDocument();
      // Scrollen bringt weitere Zeilen
      const scroller = screen.getByRole('region', { name: 'Adressen' });
      scroller.scrollTop = 34 * 3000;
      fireEvent.scroll(scroller);
      await waitFor(() => expect(screen.getByText('Netz 3000')).toBeInTheDocument());
      expect(screen.queryByText('Netz 0')).not.toBeInTheDocument();
    });
  });
});
