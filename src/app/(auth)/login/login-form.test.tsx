import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/lib/client/test-utils';
import { entraStartUrl, matchesDomainHint } from './domain-hint';
import { LoginForm } from './login-form';

const loginAction = vi.hoisted(() => vi.fn());
vi.mock('./actions', () => ({ loginAction }));
const router = { replace: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));

beforeEach(() => {
  vi.clearAllMocks();
  loginAction.mockResolvedValue({ ok: true, data: { status: 'ok', redirectTo: '/' } });
});

const HINTS = ['firma.de'];

describe('matchesDomainHint / entraStartUrl', () => {
  it('vergleicht die ganze Domain ohne Groß-/Kleinschreibung', () => {
    expect(matchesDomainHint('anna@firma.de', HINTS)).toBe(true);
    expect(matchesDomainHint(' Anna@FIRMA.de ', HINTS)).toBe(true);
    expect(matchesDomainHint('anna@sub.firma.de', HINTS)).toBe(false);
    expect(matchesDomainHint('anna@firma.dev', HINTS)).toBe(false);
    expect(matchesDomainHint('anna@nichtfirma.de', HINTS)).toBe(false);
    expect(matchesDomainHint('@firma.de', HINTS)).toBe(false);
    expect(matchesDomainHint('firma.de', HINTS)).toBe(false);
    expect(matchesDomainHint('anna@firma.de', [])).toBe(false);
  });

  it('baut die Start-URL mit login_hint und Rücksprungziel', () => {
    expect(entraStartUrl()).toBe('/api/auth/entra/start');
    expect(entraStartUrl({ loginHint: 'anna@firma.de', returnTo: '/prefixes?family=6' })).toBe(
      '/api/auth/entra/start?loginHint=anna%40firma.de&returnTo=%2Fprefixes%3Ffamily%3D6',
    );
  });
});

describe('LoginForm – direkte Weiterleitung zu Entra', () => {
  it('passende Domain: Enter im E-Mail-Feld leitet zu Microsoft, ohne lokalen Login-Versuch', async () => {
    const navigate = vi.fn();
    renderWithIntl(
      <LoginForm entraEnabled entraDomainHints={HINTS} returnTo="/vlans" navigate={navigate} />,
    );
    await userEvent.type(screen.getByLabelText('E-Mail-Adresse'), 'anna@firma.de{Enter}');
    expect(navigate).toHaveBeenCalledWith(
      '/api/auth/entra/start?loginHint=anna%40firma.de&returnTo=%2Fvlans',
    );
    expect(loginAction).not.toHaveBeenCalled();
  });

  it('nach Verlassen des Feldes: Passwortfeld entfällt, Knopf heißt „Weiter mit Microsoft“', async () => {
    const navigate = vi.fn();
    renderWithIntl(<LoginForm entraEnabled entraDomainHints={HINTS} navigate={navigate} />);
    await userEvent.type(screen.getByLabelText('E-Mail-Adresse'), 'anna@firma.de');
    expect(screen.getByLabelText('Passwort')).toBeInTheDocument();
    await userEvent.tab();
    expect(screen.queryByLabelText('Passwort')).not.toBeInTheDocument();
    expect(screen.getByTestId('login-sso-hint')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Weiter mit Microsoft' }));
    expect(navigate).toHaveBeenCalledWith('/api/auth/entra/start?loginHint=anna%40firma.de');
  });

  it('Notfallzugang: „Stattdessen mit Passwort anmelden“ führt zum lokalen Login', async () => {
    const navigate = vi.fn();
    renderWithIntl(<LoginForm entraEnabled entraDomainHints={HINTS} navigate={navigate} />);
    await userEvent.type(screen.getByLabelText('E-Mail-Adresse'), 'admin@firma.de');
    await userEvent.tab();
    await userEvent.click(
      screen.getByRole('button', { name: 'Stattdessen mit Passwort anmelden' }),
    );
    await userEvent.type(screen.getByLabelText('Passwort'), 'geheim-geheim-geheim{Enter}');
    expect(loginAction).toHaveBeenCalledWith({
      email: 'admin@firma.de',
      password: 'geheim-geheim-geheim',
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('ein bereits ausgefülltes Passwort (Passwortmanager) bleibt beim lokalen Login', async () => {
    const navigate = vi.fn();
    renderWithIntl(<LoginForm entraEnabled entraDomainHints={HINTS} navigate={navigate} />);
    const email = screen.getByLabelText('E-Mail-Adresse');
    // Passwort zuerst, dann die Adresse und Enter – das Feld wurde nie verlassen.
    await userEvent.type(screen.getByLabelText('Passwort'), 'geheim-geheim-geheim');
    await userEvent.click(email);
    await userEvent.type(email, 'admin@firma.de{Enter}');
    expect(navigate).not.toHaveBeenCalled();
    expect(loginAction).toHaveBeenCalledTimes(1);
  });

  it('andere Domain oder Entra aus: normaler lokaler Login', async () => {
    const navigate = vi.fn();
    const { unmount } = renderWithIntl(
      <LoginForm entraEnabled entraDomainHints={HINTS} navigate={navigate} />,
    );
    await userEvent.type(screen.getByLabelText('E-Mail-Adresse'), 'kunde@nordwind.example');
    await userEvent.tab();
    expect(screen.getByLabelText('Passwort')).toBeInTheDocument();
    expect(screen.queryByTestId('login-sso-hint')).not.toBeInTheDocument();
    unmount();

    renderWithIntl(<LoginForm entraEnabled={false} entraDomainHints={HINTS} navigate={navigate} />);
    await userEvent.type(screen.getByLabelText('E-Mail-Adresse'), 'anna@firma.de{Enter}');
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('login-entra')).not.toBeInTheDocument();
  });
});
