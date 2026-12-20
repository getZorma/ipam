import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import type { SearchHit } from '@/server/contracts/search';
import { GlobalSearchInput } from './global-search-input';
import { SearchResults } from './search-results';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));

const hits: SearchHit[] = [
  {
    type: 'address',
    id: 1,
    label: '10.1.1.10',
    sublabel: 'web.kunde-a.test',
    href: '/networks/5?address=10.1.1.10',
    matchedField: 'address',
  },
  {
    type: 'network',
    id: 5,
    label: '10.1.1.0/24',
    sublabel: 'Server',
    href: '/networks/5',
    matchedField: 'cidr',
  },
];

afterEach(() => vi.unstubAllGlobals());

describe('SearchResults', () => {
  it('verlinkt jeden Treffer und nennt Typ und Feld', () => {
    renderWithIntl(<SearchResults hits={hits} />);
    expect(screen.getByRole('link', { name: /10\.1\.1\.10/ })).toHaveAttribute(
      'href',
      '/networks/5?address=10.1.1.10',
    );
    expect(screen.getByText('Adresse', { selector: '[data-slot=badge]' })).toBeInTheDocument();
    expect(screen.getByText('Netz')).toBeInTheDocument();
    expect(screen.getByText('CIDR')).toBeInTheDocument();
  });
});

describe('GlobalSearchInput', () => {
  it('zeigt Vorschläge aus der API und öffnet mit Enter die Suchseite', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ query: '10.1', classification: 'text', hits, truncated: false }),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderWithIntl(<GlobalSearchInput />);
    const input = screen.getByRole('combobox', { name: 'Suchbegriff' });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '10.1' } });
    expect(await screen.findByRole('listbox')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/search?q=10.1&limit=8'),
      expect.anything(),
    );
    expect(screen.getAllByRole('option')).toHaveLength(3);

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.submit(input.closest('form')!);
    expect(push).toHaveBeenLastCalledWith('/networks/5?address=10.1.1.10');

    fireEvent.change(input, { target: { value: 'kunde a' } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    fireEvent.submit(input.closest('form')!);
    expect(push).toHaveBeenLastCalledWith('/search?q=kunde+a');
  });
});
