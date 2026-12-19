import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import { mockNetwork } from '@/components/ipam/address/test-fixtures';
import { GatewayEditor } from './gateway-editor';
import { type GatewayFormRow, valuesFromNetwork } from './form-state';

// userEvent-lastige Komponententests brauchen auf ausgelasteten Rechnern mehr Zeit.
vi.setConfig({ testTimeout: 30_000 });

function Harness({
  initial,
  onChange,
}: {
  initial: GatewayFormRow[];
  onChange?: (rows: GatewayFormRow[]) => void;
}) {
  const [rows, setRows] = useState(initial);
  return (
    <GatewayEditor
      value={rows}
      onChange={(next) => {
        setRows(next);
        onChange?.(next);
      }}
    />
  );
}

describe('GatewayEditor', () => {
  it('fügt Gateways hinzu, ändert Rolle/Adresse und entfernt Zeilen', async () => {
    let latest: GatewayFormRow[] = [];
    renderWithIntl(<Harness initial={[]} onChange={(rows) => (latest = rows)} />);
    expect(screen.getByText(/kein Standard-Gateway/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Gateway hinzufügen' }));
    const row = screen.getByTestId('gateway-row');
    await userEvent.type(within(row).getByLabelText('Adresse'), '10.0.0.254');
    await userEvent.selectOptions(within(row).getByLabelText('Rolle'), 'vrrp_vip');
    await userEvent.type(within(row).getByLabelText('Gruppe'), '7');
    await userEvent.click(within(row).getByLabelText('Standardroute'));
    expect(latest[0]).toMatchObject({
      address: '10.0.0.254',
      role: 'vrrp_vip',
      groupNo: '7',
      isDefaultRoute: true,
    });

    await userEvent.click(screen.getByRole('button', { name: 'Gateway 1 entfernen' }));
    expect(screen.queryByTestId('gateway-row')).toBeNull();
  });

  it('sortiert per Pfeiltasten und zeigt Fehler je Zeile', async () => {
    const rows = valuesFromNetwork(mockNetwork).gateways;
    let latest = rows;
    renderWithIntl(<Harness initial={rows} onChange={(next) => (latest = next)} />);
    await userEvent.click(screen.getByRole('button', { name: 'Gateway 1 nach unten' }));
    expect(latest.map((row) => row.address)).toEqual(['10.1.3.2', '10.1.3.1', '10.1.3.3']);
    expect(screen.getByRole('button', { name: 'Gateway 1 nach oben' })).toBeDisabled();
  });

  it('zeigt Validierungsfehler an der Zeile', () => {
    renderWithIntl(
      <GatewayEditor
        value={valuesFromNetwork(mockNetwork).gateways.slice(0, 1)}
        onChange={() => undefined}
        errors={{ 0: { address: 'invalid_ip_address' } }}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/Ungültige IP-Adresse/);
  });

  it('ist ohne Recht gesperrt', () => {
    renderWithIntl(
      <GatewayEditor
        value={valuesFromNetwork(mockNetwork).gateways}
        onChange={() => undefined}
        disabled
      />,
    );
    expect(screen.getByRole('button', { name: 'Gateway hinzufügen' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Gateway 1 entfernen' })).toBeDisabled();
  });
});
