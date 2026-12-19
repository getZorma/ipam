import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { renderWithIntl } from '@/lib/client/test-utils';
import { cidrStringSchema } from '@/server/contracts/common';
import type { ActionResult } from '@/server/contracts/problem';
import { FormActions, FormField, FormRootError, useActionForm } from './form';
import { CidrInput } from './ip-input';
import { Input } from '@/components/ui/input';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

// Dasselbe Schema wie am Server (Verträge sind client-sicher).
const schema = z.object({
  cidr: cidrStringSchema,
  name: z.string().trim().min(1).max(100),
});

function TestForm({ action }: { action: (input: never) => Promise<ActionResult<{ id: number }>> }) {
  const { form, submit, pending, rootError } = useActionForm({
    schema,
    action,
    defaultValues: { cidr: '', name: '' },
  });
  return (
    <form onSubmit={submit} noValidate aria-label="Test">
      <FormField control={form.control} name="cidr" label="CIDR" required>
        {({ field, inputProps }) => <CidrInput {...field} {...inputProps} showError={false} />}
      </FormField>
      <FormField control={form.control} name="name" label="Name" description="Anzeigename">
        {({ field, inputProps }) => <Input {...field} {...inputProps} />}
      </FormField>
      <FormRootError message={rootError} />
      <FormActions pending={pending} />
    </form>
  );
}

describe('Formularmuster', () => {
  it('zeigt Zod-Fehler übersetzt an den Feldern und ruft die Action nicht auf', async () => {
    const user = userEvent.setup();
    const action = vi.fn();
    renderWithIntl(<TestForm action={action} />);
    await user.type(screen.getByLabelText(/CIDR/), '10.0.0.1/24');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText(/Host-Bits|Netzbereich/)).toBeInTheDocument();
    expect(action).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/CIDR/)).toHaveAttribute('aria-invalid', 'true');
  });

  it('übergibt die geparste (kanonische) Ausgabe an die Action', async () => {
    const user = userEvent.setup();
    const action = vi.fn().mockResolvedValue({ ok: true, data: { id: 1 } });
    renderWithIntl(<TestForm action={action} />);
    await user.type(screen.getByLabelText(/CIDR/), '2001:DB8::/32');
    await user.type(screen.getByLabelText('Name'), '  Doku  ');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(action).toHaveBeenCalled());
    expect(action).toHaveBeenCalledWith({ cidr: '2001:db8::/32', name: 'Doku' });
  });

  it('bildet ProblemDetails.errors des Servers auf Felder ab', async () => {
    const user = userEvent.setup();
    const action = vi.fn().mockResolvedValue({
      ok: false,
      error: {
        type: 'urn:zorma-ipam:problem:validation_failed',
        title: 'Eingabe ungültig',
        status: 400,
        code: 'validation_failed',
        errors: [{ path: 'name', code: 'too_big', message: 'zu lang' }],
      },
    });
    renderWithIntl(<TestForm action={action} />);
    await user.type(screen.getByLabelText(/CIDR/), '10.0.0.0/24');
    await user.type(screen.getByLabelText('Name'), 'X');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText('Der Wert ist zu groß oder zu lang.')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByTestId('form-root-error')).not.toBeInTheDocument();
  });

  it('zeigt fachliche Fehler formularweit mit dem Text aus errors.json', async () => {
    const user = userEvent.setup();
    const action = vi.fn().mockResolvedValue({
      ok: false,
      error: {
        type: 'urn:zorma-ipam:problem:prefix_overlap',
        title: 'Konflikt',
        status: 409,
        code: 'prefix_overlap',
      },
    });
    renderWithIntl(<TestForm action={action} />);
    await user.type(screen.getByLabelText(/CIDR/), '10.0.0.0/24');
    await user.type(screen.getByLabelText('Name'), 'Test');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByTestId('form-root-error')).toHaveTextContent(
      'Der Prefix überschneidet sich mit einem bestehenden.',
    );
  });

  it('verknüpft Beschreibung und Pflichtmarkierung für Screenreader', () => {
    renderWithIntl(<TestForm action={vi.fn()} />);
    expect(screen.getByLabelText('Name')).toHaveAccessibleDescription('Anzeigename');
    expect(screen.getByLabelText(/CIDR/)).toHaveAttribute('aria-required', 'true');
  });
});
