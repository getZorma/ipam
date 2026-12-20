import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import type { ActionResult } from '@/server/contracts/problem';
import { TunnelForm } from './tunnel-form';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push, back: vi.fn() }),
}));

const sites = [
  { id: 1, code: 'FRA1', name: 'Frankfurt 1' },
  { id: 2, code: 'BER1', name: 'Berlin 1' },
];

describe('TunnelForm', () => {
  it('zeigt bei vpn_overlap die Konflikte und sendet erneut mit Begründung', async () => {
    const user = userEvent.setup();
    const createAction = vi
      .fn<(input: unknown) => Promise<ActionResult<{ id: number }>>>()
      .mockResolvedValueOnce({
        ok: false,
        error: {
          type: 'urn:zorma-ipam:problem:vpn_overlap',
          title: 'vpn_overlap',
          status: 409,
          code: 'vpn_overlap',
          details: {
            conflicts: [
              {
                kind: 'direct',
                tunnelIds: [],
                siteA: sites[0],
                siteB: sites[1],
                cidrA: '10.1.0.0/16',
                cidrB: '10.1.8.0/24',
                prefixAId: 3,
                prefixBId: null,
                overridden: false,
              },
            ],
          },
        },
      })
      .mockResolvedValueOnce({ ok: true, data: { id: 42 } });

    renderWithIntl(<TunnelForm sites={sites} pools={[]} createAction={createAction} />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'FRA1-BER1' } });
    fireEvent.change(screen.getByLabelText('Standort A'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Standort B'), { target: { value: '2' } });
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    expect(await screen.findByTestId('vpn-overlap')).toBeInTheDocument();
    expect(screen.getByText('10.1.8.0/24')).toBeInTheDocument();
    expect(createAction.mock.calls[0]![0]).toMatchObject({
      name: 'FRA1-BER1',
      siteAId: 1,
      siteBId: 2,
      transferNetwork: { mode: 'auto', family: 4 },
    });
    expect(createAction.mock.calls[0]![0]).not.toHaveProperty('overrideConflicts');

    fireEvent.change(screen.getByLabelText('Begründung'), {
      target: { value: 'NAT auf der Firewall' },
    });
    await user.click(screen.getByRole('button', { name: 'Mit Begründung speichern' }));
    await waitFor(() => expect(createAction).toHaveBeenCalledTimes(2));
    expect(createAction.mock.calls[1]![0]).toMatchObject({
      overrideConflicts: { reason: 'NAT auf der Firewall' },
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith('/vpn/tunnels/42'));
  }, 20_000);
});
