import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import { ConfirmDialog } from './confirm-dialog';

describe('ConfirmDialog', () => {
  it('bestätigt und schließt', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    renderWithIntl(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Prefix löschen?"
        description="Kinder rücken auf."
        confirmLabel="Löschen"
        destructive
        onConfirm={onConfirm}
      />,
    );
    expect(screen.getByRole('alertdialog')).toHaveAccessibleName('Prefix löschen?');
    await user.click(screen.getByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('verlangt bei requireText die exakte Eingabe', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    renderWithIntl(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        requireText="10.0.0.0/8"
        confirmLabel="Löschen"
        onConfirm={onConfirm}
      />,
    );
    const button = screen.getByRole('button', { name: 'Löschen' });
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText(/eintippen/), '10.0.0.0/8');
    expect(button).toBeEnabled();
    await user.click(button);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
  });

  it('bleibt offen, wenn die Aktion fehlschlägt', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    renderWithIntl(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        confirmLabel="Ja"
        onConfirm={() => Promise.reject(new Error('x'))}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Ja' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ja' })).toBeEnabled());
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
