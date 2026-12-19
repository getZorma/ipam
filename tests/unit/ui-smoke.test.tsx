import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Button } from '@/components/ui/button';

// Rauchtest des UI-Testgerüsts (jsdom + Testing Library + shadcn-Komponente).
describe('UI-Testgerüst', () => {
  it('rendert eine shadcn-Komponente und verarbeitet Klicks', async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Speichern</Button>);
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(onClick).toHaveBeenCalledOnce();
  });
});
