import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Changelog } from './changelog';

describe('Changelog', () => {
  it('rendert Markdown', () => {
    render(<Changelog markdown={'## Neu\n\n- Eins\n- **Zwei**'} />);
    expect(screen.getByRole('heading', { name: 'Neu' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('entfernt Skripte, Event-Handler und javascript:-Links', () => {
    const { container } = render(
      <Changelog
        markdown={[
          '<script>window.__pwned = 1</script>',
          '<img src=x onerror="window.__pwned = 2">',
          '[klick](javascript:alert(1))',
          '<a href="https://example.test" onclick="x()">roh</a>',
        ].join('\n\n')}
      />,
    );
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('[onerror]')).toBeNull();
    expect(container.querySelector('[onclick]')).toBeNull();
    for (const link of container.querySelectorAll('a')) {
      expect(link.getAttribute('href') ?? '').not.toMatch(/^javascript:/i);
    }
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('öffnet Links in neuem Tab ohne Referrer', () => {
    render(<Changelog markdown="[Doku](https://example.test/doku)" />);
    const link = screen.getByRole('link', { name: 'Doku' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(link.getAttribute('rel')).toContain('noreferrer');
  });
});
