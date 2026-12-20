import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { hasReauthHandler, requestReauth } from '@/lib/client/reauth';
import { renderWithIntl } from '@/lib/client/test-utils';
import { ReauthDialog } from './reauth-dialog-client';

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/auth',
  useSearchParams: () => new URLSearchParams(),
}));

describe('ReauthDialog', () => {
  it('meldet sich an, bestätigt mit Passwort + Code und beantwortet die Anfrage mit true', async () => {
    const action = vi.fn(async () => ({ ok: true as const, data: { ok: true } }));
    const view = renderWithIntl(<ReauthDialog method="password" action={action} />);
    expect(hasReauthHandler()).toBe(true);

    let answer: Promise<boolean>;
    act(() => {
      answer = requestReauth({ maxAgeMinutes: 5 });
    });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(/Passwort/), 'geheim');
    await user.type(screen.getByLabelText(/Code/), '123456');
    await user.click(screen.getByRole('button', { name: 'Bestätigen' }));
    await expect(answer!).resolves.toBe(true);
    expect(action).toHaveBeenCalledWith({ password: 'geheim', code: '123456' });

    view.unmount();
    expect(hasReauthHandler()).toBe(false);
  });

  it('falsches Passwort: Meldung, Dialog bleibt; Abbrechen ⇒ false', async () => {
    const action = vi.fn(async () => ({ ok: true as const, data: { ok: false } }));
    renderWithIntl(<ReauthDialog method="password" action={action} />);
    let answer: Promise<boolean>;
    act(() => {
      answer = requestReauth();
    });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(/Passwort/), 'falsch');
    await user.click(screen.getByRole('button', { name: 'Bestätigen' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('fehlgeschlagen');
    await user.keyboard('{Escape}');
    await expect(answer!).resolves.toBe(false);
    await waitFor(() => expect(screen.queryByTestId('reauth-dialog')).toBeNull());
  });
});
