import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import type { UpdateOverviewDto } from '@/server/contracts/system';
import { UpdatesView } from './updates-view';

const actions = vi.hoisted(() => ({
  startUpdateAction: vi.fn(),
  rollbackAction: vi.fn(),
  startBackupAction: vi.fn(),
  checkNowAction: vi.fn(),
}));
vi.mock('./actions', () => actions);
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  listeners = new Map<string, (event: MessageEvent<string>) => void>();
  closed = false;
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
    this.listeners.set(type, listener);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    this.listeners.get(type)?.({ data: JSON.stringify(data) } as MessageEvent<string>);
  }
}

const overview = (extra: Partial<UpdateOverviewDto> = {}): UpdateOverviewDto => ({
  installedVersion: '1.2.0',
  channel: 'stable',
  checkEnabled: true,
  lastCheckAt: '2026-12-19T08:00:00.000Z',
  lastCheckError: null,
  updaterReachable: true,
  busy: false,
  rollback: { available: false, previousVersion: null, method: null },
  lastBackupAt: null,
  available: [
    {
      version: '1.3.0',
      publishedAt: '2026-12-01T00:00:00.000Z',
      securityFix: true,
      contract: false,
      installable: true,
      path: null,
      changelog: '- Sicherheitsfix',
    },
    {
      version: '1.5.0',
      publishedAt: '2026-12-10T00:00:00.000Z',
      securityFix: false,
      contract: true,
      installable: false,
      path: ['1.3.0', '1.4.0', '1.5.0'],
      changelog: null,
    },
  ],
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

const view = (o: UpdateOverviewDto, running: string | null = null) =>
  renderWithIntl(<UpdatesView overview={o} jobs={[]} backups={[]} runningJobId={running} />);

describe('UpdatesView', () => {
  it('zeigt Version, Kanal und die Kennzeichen je Release', () => {
    view(overview());
    expect(screen.getByText('1.2.0')).toBeInTheDocument();
    const security = screen.getByTestId('release-1.3.0');
    expect(within(security).getByText('Sicherheitsupdate')).toBeInTheDocument();
    const contract = screen.getByTestId('release-1.5.0');
    expect(within(contract).getByText('Nicht ohne Restore rückrollbar')).toBeInTheDocument();
    expect(within(contract).getByText('Zwischenversion nötig')).toBeInTheDocument();
    expect(within(contract).getByText(/1\.3\.0 → 1\.4\.0 → 1\.5\.0/)).toBeInTheDocument();
    // Zwischenversion nötig ⇒ nicht direkt installierbar
    expect(
      within(contract).getByRole('button', { name: /Aktualisieren auf 1\.5\.0/ }),
    ).toBeDisabled();
  });

  it('Start verlangt das Eintippen der Zielversion; erst dann wird die Action gerufen', async () => {
    actions.startUpdateAction.mockResolvedValue({
      ok: true,
      data: { jobId: 'upd-20261219T101500Z-ab12cd' },
    });
    const user = userEvent.setup();
    view(overview());
    await user.click(screen.getByRole('button', { name: 'Aktualisieren auf 1.3.0' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'Update starten' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox'), '1.3.1');
    expect(confirm).toBeDisabled();
    await user.clear(within(dialog).getByRole('textbox'));
    await user.type(within(dialog).getByRole('textbox'), '1.3.0');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() =>
      expect(actions.startUpdateAction).toHaveBeenCalledWith({
        version: '1.3.0',
        confirmVersion: '1.3.0',
      }),
    );
    // Fortschritt wird live per SSE angezeigt
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    expect(FakeEventSource.instances[0]!.url).toBe(
      '/api/admin/system/updates/jobs/upd-20261219T101500Z-ab12cd/stream',
    );
  });

  it('sperrt Aktionen, wenn der Updater nicht erreichbar ist oder ein Job läuft', () => {
    view(overview({ updaterReachable: false }));
    expect(screen.getByRole('alert')).toHaveTextContent('nicht erreichbar');
    expect(screen.getByRole('button', { name: 'Aktualisieren auf 1.3.0' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Backup jetzt erstellen' })).toBeDisabled();
  });

  it('Rollback erscheint nur, wenn möglich, und nennt die Methode', () => {
    view(overview({ rollback: { available: true, previousVersion: '1.1.0', method: 'restore' } }));
    expect(screen.getByRole('heading', { name: 'Auf Vorversion zurück' })).toBeInTheDocument();
    expect(screen.getAllByText(/Datenbank wird aus dem Backup/).length).toBeGreaterThan(0);
  });

  it('läuft bereits ein Job, wird dessen Fortschritt sofort verbunden', () => {
    view(overview(), 'upd-20261219T101500Z-ab12cd');
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});

describe('JobProgress (SSE)', () => {
  const event = (seq: number, step: string, type: string) => ({
    seq,
    ts: '2026-12-19T10:15:00.000Z',
    jobId: 'upd-20261219T101500Z-ab12cd',
    type,
    step,
  });

  it('zeigt Schritte, dedupliziert nach seq (Wiederverbindung) und bietet am Ende „neu laden“', async () => {
    view(overview(), 'upd-20261219T101500Z-ab12cd');
    const source = FakeEventSource.instances[0]!;
    act(() => {
      source.onopen?.();
      source.emit('journal', event(1, 'preflight', 'step.started'));
      source.emit('journal', event(2, 'preflight', 'step.succeeded'));
      // erneute Zustellung nach Reconnect: darf nichts doppeln
      source.emit('journal', event(2, 'preflight', 'step.succeeded'));
      source.emit('journal', event(3, 'backup', 'step.started'));
    });
    const list = screen.getByRole('list', { name: 'Fortschritt' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText('Erledigt')).toBeInTheDocument();
    expect(within(list).getByText('Läuft')).toBeInTheDocument();

    act(() => source.onerror?.());
    expect(screen.getByRole('status')).toHaveTextContent('verbinde neu');

    act(() => source.emit('done', { lastSeq: 3 }));
    expect(screen.getByRole('button', { name: 'Seite neu laden' })).toBeInTheDocument();
    expect(source.closed).toBe(true);
  });
});
