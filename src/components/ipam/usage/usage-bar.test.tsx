import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import { UsageBar, usageLevel } from './usage-bar';

describe('UsageBar', () => {
  it('IPv4: Balken mit Prozent und „x von y“', () => {
    renderWithIntl(
      <UsageBar usage={{ unit: 'addresses', used: '137', total: '254', percent: 53.9 }} />,
    );
    const meter = screen.getByRole('meter', { name: 'Auslastung' });
    expect(meter).toHaveAttribute('aria-valuenow', '53.9');
    expect(screen.getByText(/53,9\s?% belegt/)).toBeInTheDocument();
    expect(screen.getByText('137 von 254')).toBeInTheDocument();
    expect(screen.getByTestId('usage-bar')).toHaveAttribute('data-level', 'normal');
  });

  it('IPv6: nur Anzahl, kein Prozentwert', () => {
    renderWithIntl(
      <UsageBar usage={{ unit: 'count', used: '12345', total: null, percent: null }} />,
    );
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.getByTestId('usage-count')).toHaveTextContent('12.345 belegt');
  });

  it('hohe Auslastung trägt Text und Symbol, nicht nur Farbe', () => {
    renderWithIntl(
      <UsageBar usage={{ unit: 'addresses', used: '250', total: '254', percent: 98.4 }} />,
    );
    expect(screen.getByText('Fast voll')).toBeInTheDocument();
    expect(screen.getByTestId('usage-bar')).toHaveAttribute('data-level', 'critical');
    expect(usageLevel(80)).toBe('high');
    expect(usageLevel(null)).toBe('normal');
  });
});
