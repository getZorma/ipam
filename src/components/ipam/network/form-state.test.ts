import { describe, expect, it } from 'vitest';
import { mockNetwork } from '@/components/ipam/address/test-fixtures';
import {
  emptyNetworkValues,
  parseCreateInput,
  parseEditInput,
  rowErrors,
  topErrors,
  valuesFromNetwork,
} from './form-state';

const extras = {
  version: 1,
  reason: 'Gateway getauscht',
  removedGatewayMode: 'reserve' as const,
  confirmTakeover: [],
};

describe('Formularzustand „Netz bearbeiten“', () => {
  it('übernimmt das Netz verlustfrei in Formularwerte und zurück in die Eingabe', () => {
    const values = valuesFromNetwork(mockNetwork);
    expect(values.gateways).toHaveLength(3);
    expect(values.dnsServers).toBe('10.0.0.53\n10.0.1.53');
    const parsed = parseEditInput(values, extras);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.settings.gateways[1]).toMatchObject({
      address: '10.1.3.2',
      role: 'fhrp_member',
      groupNo: 3,
      priority: 110,
      device: 'rt-fra1-a',
    });
    expect(parsed.data.settings.dhcpRanges).toEqual([
      { start: '10.1.3.100', end: '10.1.3.119', description: 'Gäste' },
    ]);
    expect(parsed.data.settings.dnsServers).toEqual(['10.0.0.53', '10.0.1.53']);
  });

  it('meldet Fehler je Gateway-Zeile mit Pfad', () => {
    const values = valuesFromNetwork(mockNetwork);
    values.gateways[1]!.address = '10.1.3';
    values.gateways[2]!.priority = '999';
    const parsed = parseEditInput(values, extras);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    const errors = rowErrors(parsed.issues, 'gateways');
    expect(errors[1]?.address).toBe('invalid_ip_address');
    expect(errors[2]?.priority).toBeDefined();
  });

  it('verlangt eine Begründung von mindestens 5 Zeichen', () => {
    const parsed = parseEditInput(valuesFromNetwork(mockNetwork), { ...extras, reason: 'x' });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(topErrors(parsed.issues).reason).toBeDefined();
  });

  it('Anlegen: CIDR wird geprüft, Begründung nur mit Gateways nötig', () => {
    const values = emptyNetworkValues({ cidr: '10.9.0.0/24' });
    expect(parseCreateInput(values, '').ok).toBe(true);
    expect(parseCreateInput({ ...values, cidr: '10.9.0.1/24' }, '').ok).toBe(false);
  });
});
