import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import { PrefixFilter } from './prefix-filter';
import { RootToolbar } from './root-toolbar';
import { actionMocks, allCapabilities, readOnlyCapabilities, sites } from './test-fixtures';

const replace = vi.fn();
let search = '';
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, refresh: vi.fn() }),
  usePathname: () => '/prefixes',
  useSearchParams: () => new URLSearchParams(search),
}));

describe('PrefixFilter', () => {
  it('schreibt Familie und Standort in die URL', async () => {
    const user = userEvent.setup();
    search = '';
    renderWithIntl(<PrefixFilter sites={sites} />);
    await user.selectOptions(screen.getByLabelText('Adressfamilie'), '6');
    expect(replace).toHaveBeenLastCalledWith('/prefixes?family=6');
    await user.selectOptions(screen.getByLabelText('Standort'), '2');
    expect(replace).toHaveBeenLastCalledWith('/prefixes?site=2');
    expect(screen.queryByRole('button', { name: 'Filter zurücksetzen' })).not.toBeInTheDocument();
  });

  it('übernimmt aktive Filter und kann sie zurücksetzen', async () => {
    const user = userEvent.setup();
    search = 'family=4&site=1';
    renderWithIntl(<PrefixFilter sites={sites} />);
    expect(screen.getByLabelText('Adressfamilie')).toHaveValue('4');
    expect(screen.getByLabelText('Standort')).toHaveValue('1');
    await user.click(screen.getByRole('button', { name: 'Filter zurücksetzen' }));
    expect(replace).toHaveBeenLastCalledWith('/prefixes');
  });
});

describe('RootToolbar', () => {
  it('zeigt „Container anlegen“ und „Netz anlegen“ nur mit Recht', () => {
    const actions = actionMocks();
    const { rerender } = renderWithIntl(
      <RootToolbar
        capabilities={allCapabilities}
        sites={sites}
        createContainer={actions.createContainer}
      />,
    );
    expect(screen.getByRole('button', { name: 'Container anlegen' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Netz anlegen' })).toHaveAttribute(
      'href',
      '/networks/new',
    );
    rerender(
      <RootToolbar
        capabilities={readOnlyCapabilities}
        sites={sites}
        createContainer={actions.createContainer}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Container anlegen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Netz anlegen' })).not.toBeInTheDocument();
  });
});
