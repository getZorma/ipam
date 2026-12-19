import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import messages from '@/i18n/messages/de';
import type { AuditCustomerDto, AuditStaffDto } from '@/server/contracts/audit';
import { AuditTable } from './audit-table';
import { diffRows } from './format';
import { HistoryList } from './history-list';

const wrap = (ui: ReactNode) =>
  render(
    <NextIntlClientProvider locale="de" messages={messages} timeZone="UTC">
      {ui}
    </NextIntlClientProvider>,
  );

const staffEntry: AuditStaffDto = {
  id: 2,
  ts: '2026-12-19T10:00:00.000Z',
  actorLabel: 'Nina Netz',
  actorIsOperator: true,
  action: 'network.gateways.update',
  entityType: 'network',
  entityId: 7,
  entityLabel: '10.1.1.0/24',
  diff: { gateways: [[{ address: '10.1.1.1' }], [{ address: '10.1.1.254' }]] },
  actorUserId: 11,
  actorType: 'user',
  authMethod: 'password',
  ip: '198.51.100.7',
  requestId: 'req-1',
  customerId: 3,
  siteId: 1,
  reason: 'Umstellung auf VRRP',
};

const customerEntry: AuditCustomerDto = {
  id: 1,
  ts: '2026-12-18T09:00:00.000Z',
  actorLabel: 'operator',
  actorIsOperator: true,
  action: 'address.update',
  entityType: 'address',
  entityId: 9,
  entityLabel: '10.1.1.10',
  diff: { hostname: ['alt.test', 'neu.test'] },
};

describe('HistoryList', () => {
  it('zeigt Aktion, Akteur, Zeit und Differenz', () => {
    wrap(<HistoryList entries={[staffEntry]} />);
    const entry = screen.getByTestId('history-entry');
    expect(within(entry).getByText('Gateways geändert')).toBeInTheDocument();
    expect(within(entry).getByText('Nina Netz')).toBeInTheDocument();
    expect(within(entry).getByText(/Umstellung auf VRRP/)).toBeInTheDocument();
    expect(entry.querySelector('time')).toHaveAttribute('datetime', staffEntry.ts);
    expect(within(entry).getByTestId('audit-diff')).toHaveAttribute('data-kind', 'changes');
  });

  it('Kundensicht: interne Akteure erscheinen als „Betreiber“', () => {
    wrap(<HistoryList entries={[customerEntry]} />);
    expect(screen.getByText('Betreiber')).toBeInTheDocument();
    expect(screen.queryByText('operator')).not.toBeInTheDocument();
    expect(screen.getByText('alt.test')).toBeInTheDocument();
    expect(screen.getByText('neu.test')).toBeInTheDocument();
  });

  it('Kundenbenutzer erscheinen mit Namen', () => {
    wrap(
      <HistoryList
        entries={[{ ...customerEntry, actorLabel: 'Klara Kunde', actorIsOperator: false }]}
      />,
    );
    expect(screen.getByText('Klara Kunde')).toBeInTheDocument();
  });

  it('leerer Verlauf und Link auf ältere Einträge', () => {
    wrap(<HistoryList entries={[]} moreHref="?historyCursor=abc" />);
    expect(screen.getByText('Noch keine Änderungen protokolliert.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ältere Einträge laden' })).toHaveAttribute(
      'href',
      '?historyCursor=abc',
    );
  });

  it('Objekt optional mit eigenem Link', () => {
    wrap(
      <HistoryList
        entries={[customerEntry]}
        showEntity
        entityHref={() => '/portal/addresses/9'}
        title={null}
      />,
    );
    expect(screen.getByText('Adresse')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '10.1.1.10' })).toHaveAttribute(
      'href',
      '/portal/addresses/9',
    );
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});

describe('AuditTable', () => {
  it('zeigt Betreiber-Details (IP, Request-ID, Begründung) und verlinkt das Objekt', () => {
    wrap(<AuditTable entries={[staffEntry]} />);
    const row = screen.getByTestId('audit-row');
    expect(within(row).getByText('198.51.100.7')).toBeInTheDocument();
    expect(within(row).getByText(/req-1/)).toBeInTheDocument();
    expect(within(row).getByText(/Umstellung auf VRRP/)).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: '10.1.1.0/24' })).toHaveAttribute(
      'href',
      '/networks/7',
    );
  });

  it('leere Tabelle', () => {
    wrap(<AuditTable entries={[]} />);
    expect(screen.getByText('Keine Einträge gefunden.')).toBeInTheDocument();
  });
});

describe('diffRows()', () => {
  it('erkennt Snapshots und Anlage', () => {
    expect(diffRows({ snapshot: { a: 1 } })).toEqual({
      kind: 'snapshot',
      rows: [{ field: 'a', before: 1, after: null }],
    });
    expect(diffRows({ created: { a: 1 } }).kind).toBe('created');
    expect(diffRows({ a: [1, 2] })).toEqual({
      kind: 'changes',
      rows: [{ field: 'a', before: 1, after: 2 }],
    });
    expect(diffRows(null).rows).toEqual([]);
  });
});
