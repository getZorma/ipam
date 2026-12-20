import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import type { AuditCustomerDto } from '@/server/contracts/audit';
import { AddressDetailSheet } from './address-detail-sheet';
import { AddressHistory } from './address-history';
import { mockAddresses } from './test-fixtures';
import type { AddressCallbacks } from './types';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

const entry: AuditCustomerDto = {
  id: 7,
  ts: '2026-12-18T09:00:00.000Z',
  actorLabel: 'operator',
  actorIsOperator: true,
  action: 'address.update',
  entityType: 'address',
  entityId: 4,
  entityLabel: '10.1.3.10',
  diff: { hostname: ['alt.kunde-a.test', 'fw.kunde-a.test'] },
};

type Load = NonNullable<AddressCallbacks['history']>;
const problem = (status: number, code: string) =>
  ({
    ok: false as const,
    error: { type: `urn:zorma-ipam:problem:${code}`, title: code, status, code },
  }) as Awaited<ReturnType<Load>>;

describe('AddressHistory', () => {
  it('lädt den Verlauf der Adresse und zeigt die Einträge', async () => {
    const load = vi.fn<Load>().mockResolvedValue({ ok: true, data: { value: [entry] } });
    renderWithIntl(<AddressHistory addressId={4} version={3} load={load} />);
    expect(load).toHaveBeenCalledWith({ id: 4 });
    const item = await screen.findByTestId('history-entry');
    expect(item).toHaveAttribute('data-action', 'address.update');
    // Kundensicht: interner Akteur erscheint als „Betreiber“.
    expect(item).toHaveTextContent('Betreiber');
    await userEvent.click(screen.getByText('Änderungen anzeigen'));
    expect(item).toHaveTextContent('fw.kunde-a.test');
  });

  it('zeigt einen leeren Verlauf als solchen', async () => {
    const load = vi.fn<Load>().mockResolvedValue({ ok: true, data: { value: [] } });
    renderWithIntl(<AddressHistory addressId={4} version={1} load={load} />);
    expect(await screen.findByText('Noch keine Änderungen protokolliert.')).toBeInTheDocument();
  });

  it.each([
    [403, 'forbidden'],
    [404, 'not_found'],
  ])('blendet den Abschnitt bei %i aus (kein Verlauf für diesen Akteur)', async (status, code) => {
    const load = vi.fn<Load>().mockResolvedValue(problem(status, code));
    renderWithIntl(<AddressHistory addressId={4} version={1} load={load} />);
    await waitFor(() => expect(screen.queryByTestId('address-history')).not.toBeInTheDocument());
  });

  it('meldet einen Ladefehler, ohne die Seitenleiste zu blockieren', async () => {
    const load = vi.fn<Load>().mockResolvedValue(problem(500, 'internal'));
    renderWithIntl(<AddressHistory addressId={4} version={1} load={load} />);
    expect(await screen.findByText('Der Verlauf konnte nicht geladen werden.')).toBeInTheDocument();
  });
});

describe('AddressDetailSheet', () => {
  it('bindet den Verlauf ein, sobald die Seite `callbacks.history` übergibt', async () => {
    const history = vi.fn<Load>().mockResolvedValue({ ok: true, data: { value: [entry] } });
    const address = mockAddresses[3]!;
    renderWithIntl(
      <AddressDetailSheet
        address={address}
        onOpenChange={() => {}}
        userType="staff"
        editable={new Set(['hostname'])}
        callbacks={{ history }}
        onDone={() => {}}
      />,
    );
    expect(await screen.findByTestId('history-entry')).toBeInTheDocument();
    expect(history).toHaveBeenCalledWith({ id: address.id });
  });

  it('ohne `callbacks.history` gibt es keinen Verlaufsabschnitt', () => {
    renderWithIntl(
      <AddressDetailSheet
        address={mockAddresses[3]!}
        onOpenChange={() => {}}
        userType="staff"
        editable={new Set()}
        callbacks={{}}
        onDone={() => {}}
      />,
    );
    expect(screen.queryByTestId('address-history')).not.toBeInTheDocument();
  });
});
