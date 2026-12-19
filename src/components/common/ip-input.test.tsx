import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import { CidrInput, IpInput } from './ip-input';

function Controlled({
  initial = '',
  onValue,
  kind = 'ip',
  ...rest
}: {
  initial?: string;
  onValue?: (value: string) => void;
  kind?: 'ip' | 'cidr';
  family?: 4 | 6 | 'any';
}) {
  const [value, setValue] = useState(initial);
  const change = (next: string) => {
    setValue(next);
    onValue?.(next);
  };
  return kind === 'ip' ? (
    <IpInput aria-label="Adresse" value={value} onChange={change} {...rest} />
  ) : (
    <CidrInput aria-label="Netz" value={value} onChange={change} {...rest} />
  );
}

describe('IpInput', () => {
  it('zeigt erst nach dem Verlassen einen Fehler und markiert das Feld', async () => {
    const user = userEvent.setup();
    renderWithIntl(<Controlled />);
    const input = screen.getByRole('textbox', { name: 'Adresse' });
    await user.type(input, '10.0.0');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.tab();
    expect(screen.getByRole('alert')).toHaveTextContent('Ungültige IP-Adresse');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/Ungültige IP-Adresse/);
  });

  it('wandelt gültige Eingaben beim Verlassen in die kanonische Schreibweise', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    renderWithIntl(<Controlled onValue={onValue} />);
    await user.type(screen.getByRole('textbox', { name: 'Adresse' }), '2001:DB8:0:0:0:0:0:1');
    await user.tab();
    expect(screen.getByRole('textbox', { name: 'Adresse' })).toHaveValue('2001:db8::1');
    expect(onValue).toHaveBeenLastCalledWith('2001:db8::1');
  });

  it('lehnt die falsche Familie ab', async () => {
    const user = userEvent.setup();
    renderWithIntl(<Controlled family={6} />);
    await user.type(screen.getByRole('textbox', { name: 'Adresse' }), '10.0.0.1');
    await user.tab();
    expect(screen.getByRole('alert')).toHaveTextContent('IPv6');
  });

  it('zeigt keine eigene Meldung, wenn das Formular das Feld bereits als ungültig markiert', async () => {
    const user = userEvent.setup();
    renderWithIntl(<IpInput aria-label="Adresse" aria-invalid value="x" onChange={() => {}} />);
    await user.click(screen.getByRole('textbox'));
    await user.tab();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('CidrInput', () => {
  it('zeigt Maske und Adressanzahl zu gültigen IPv4-Netzen', async () => {
    renderWithIntl(<Controlled kind="cidr" initial="10.0.0.0/24" />);
    expect(screen.getByTestId('cidr-summary')).toHaveTextContent('Maske 255.255.255.0');
    expect(screen.getByTestId('cidr-summary')).toHaveTextContent('256 Adressen');
  });

  it('nennt IPv6-Größen als Zweierpotenz', () => {
    renderWithIntl(<Controlled kind="cidr" initial="2001:db8::/64" />);
    expect(screen.getByTestId('cidr-summary')).toHaveTextContent('2^64 Adressen');
  });

  it('meldet gesetzte Host-Bits', async () => {
    const user = userEvent.setup();
    renderWithIntl(<Controlled kind="cidr" />);
    await user.type(screen.getByRole('textbox', { name: 'Netz' }), '10.0.0.1/24');
    await user.tab();
    expect(screen.getByRole('alert')).toHaveTextContent('Host-Bits');
    expect(screen.queryByTestId('cidr-summary')).not.toBeInTheDocument();
  });
});
