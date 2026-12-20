import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import { PageHeader } from './page-header';
import { EmptyState, ErrorState, LoadingState, MockNotice } from './states';

describe('Zustände', () => {
  it('EmptyState zeigt Titel, Hinweis und Aktion', () => {
    renderWithIntl(
      <EmptyState
        title="Keine Prefixe"
        description="Legen Sie den ersten Container an."
        action={<button>Anlegen</button>}
      />,
    );
    expect(screen.getByText('Keine Prefixe')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Anlegen' })).toBeInTheDocument();
  });

  it('ErrorState übersetzt den Code und bietet „Erneut versuchen“', async () => {
    const onRetry = vi.fn();
    renderWithIntl(
      <ErrorState
        error={{ type: 't', title: 'Konflikt', status: 409, code: 'prefix_exhausted' }}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Im Container ist kein passender Block mehr frei.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('ErrorState und Texte erscheinen auch auf Englisch', () => {
    renderWithIntl(
      <ErrorState error={{ type: 't', title: 'x', status: 403, code: 'forbidden' }} />,
      { locale: 'en' },
    );
    expect(screen.getByRole('alert')).toHaveTextContent('not allowed');
  });

  it('LoadingState ist als Status ausgezeichnet', () => {
    renderWithIntl(<LoadingState rows={3} />);
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Lädt …')).toBeInTheDocument();
  });

  it('MockNotice weist auf Mock-Daten hin', () => {
    renderWithIntl(<MockNotice />);
    expect(screen.getByRole('status')).toHaveTextContent('Mock-Daten');
  });
});

describe('PageHeader', () => {
  it('zeigt Brotkrumen, Titel und Aktionen', () => {
    render(
      <PageHeader
        title="10.0.0.0/8"
        description="RFC1918"
        breadcrumbs={[{ label: 'Prefixe', href: '/prefixes' }, { label: '10.0.0.0/8' }]}
        breadcrumbLabel="Brotkrumen"
        actions={<button>Aufteilen</button>}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: '10.0.0.0/8' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Brotkrumen' });
    expect(nav).toHaveTextContent('Prefixe');
    expect(screen.getByRole('link', { name: 'Prefixe' })).toHaveAttribute('href', '/prefixes');
    expect(screen.getByRole('button', { name: 'Aufteilen' })).toBeInTheDocument();
  });
});
