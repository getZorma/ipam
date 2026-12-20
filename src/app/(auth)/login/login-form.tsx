'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState, useTransition } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { loginAction } from './actions';
import { entraStartUrl, matchesDomainHint } from './domain-hint';

/** Ziel nach einem Login, der noch einen Schritt verlangt (2FA einrichten, Passwort ändern). */
const ACCOUNT_SECURITY_PATH = '/account/security';

export function LoginForm({
  returnTo,
  entraEnabled,
  entraDomainHints = [],
  navigate = (url) => window.location.assign(url),
}: {
  /** Bereits geprüfter relativer Pfad; der Server prüft ihn beim Login erneut. */
  returnTo?: string;
  entraEnabled: boolean;
  /** E-Mail-Domains, bei denen die Anmeldung direkt zu Microsoft führt (nur bei aktivem Entra). */
  entraDomainHints?: readonly string[];
  /** Vollständiger Seitenwechsel zum Entra-Start (Route Handler); in Tests ersetzbar. */
  navigate?: (url: string) => void;
}) {
  const t = useTranslations('auth.login');
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  /** Microsoft-Modus: Passwortfeld entfällt, Absenden leitet zu Entra. */
  const [sso, setSso] = useState(false);
  /** Ausdrücklich Passwort-Login gewählt (z. B. lokales Notfallkonto in einer Entra-Domain). */
  const [forceLocal, setForceLocal] = useState(false);

  const hinted = (value: string) =>
    entraEnabled && !forceLocal && matchesDomainHint(value, entraDomainHints);

  // Das Feld bleibt unkontrolliert (wie das Passwortfeld): Eingaben vor der Hydration gehen so
  // nicht verloren. Während des Tippens wird der Microsoft-Modus nur verlassen, nie betreten –
  // sonst springt das Formular mitten im Wort; betreten wird er beim Verlassen des Feldes.
  function onEmailChange(value: string) {
    if (sso && !hinted(value)) setSso(false);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') ?? '');
    const password = String(form.get('password') ?? '');
    setError(null);

    // Domain aus den Entra-Hinweisen: direkt zu Microsoft. Ein (z. B. vom Passwortmanager)
    // ausgefülltes Passwort gilt als Wunsch nach dem lokalen Login.
    if (hinted(email) && (sso || password === '')) {
      setSso(true);
      navigate(entraStartUrl({ loginHint: email, returnTo }));
      return;
    }

    startTransition(async () => {
      let result: Awaited<ReturnType<typeof loginAction>>;
      try {
        result = await loginAction({ email, password, ...(returnTo ? { returnTo } : {}) });
      } catch {
        setError(t('unavailable'));
        return;
      }

      if (!result.ok) {
        const { code } = result.error;
        // Ungültige Eingaben (z. B. keine E-Mail-Adresse) sehen aus wie ein Fehlversuch.
        setError(
          code === 'rate_limited'
            ? t('rateLimited')
            : code === 'validation_failed'
              ? t('failed')
              : t('unavailable'),
        );
        return;
      }

      const outcome = result.data;
      switch (outcome.status) {
        case 'ok':
          // Das Session-Cookie ist gesetzt; der Router lädt Layouts und Daten damit neu.
          router.replace(outcome.redirectTo);
          return;
        case 'mfa_required':
          router.push(
            returnTo ? `/login/2fa?returnTo=${encodeURIComponent(returnTo)}` : '/login/2fa',
          );
          return;
        case 'mfa_setup_required':
          router.replace(`${ACCOUNT_SECURITY_PATH}?setup=totp`);
          return;
        case 'password_change_required':
          router.replace(`${ACCOUNT_SECURITY_PATH}?change=password`);
          return;
        case 'failed':
          setError(
            outcome.retryAfterSeconds
              ? t('lockedMinutes', { minutes: Math.ceil(outcome.retryAfterSeconds / 60) })
              : t('failed'),
          );
          return;
      }
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <form className="flex flex-col gap-4" onSubmit={onSubmit} noValidate>
        {error ? (
          <Alert variant="destructive" role="alert" data-testid="login-error">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-col gap-2">
          <Label htmlFor="login-email">{t('email')}</Label>
          <Input
            id="login-email"
            name="email"
            type="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            autoFocus
            disabled={pending}
            aria-invalid={error ? true : undefined}
            onChange={(event) => onEmailChange(event.target.value)}
            onBlur={(event) => setSso(hinted(event.target.value))}
          />
        </div>

        {sso ? (
          <div className="flex flex-col gap-2 text-sm" data-testid="login-sso-hint">
            <p className="text-muted-foreground">{t('entraHint')}</p>
            <button
              type="button"
              className="self-start text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              onClick={() => {
                setForceLocal(true);
                setSso(false);
              }}
            >
              {t('useLocal')}
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="login-password">{t('password')}</Label>
              <Link
                href="/forgot-password"
                className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                {t('forgotPassword')}
              </Link>
            </div>
            <Input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              disabled={pending}
              aria-invalid={error ? true : undefined}
            />
          </div>
        )}

        <Button type="submit" size="lg" disabled={pending} data-testid="login-submit">
          {sso ? t('entraContinue') : pending ? t('submitting') : t('submit')}
        </Button>
      </form>

      {entraEnabled ? (
        <>
          <div className="flex items-center gap-3">
            <Separator className="flex-1" />
            <span className="text-xs text-muted-foreground uppercase">{t('or')}</span>
            <Separator className="flex-1" />
          </div>
          <Button asChild variant="outline" size="lg">
            {/* Kein <Link>: Der Route Handler leitet zu Microsoft weiter (kein Prefetch). */}
            <a href={entraStartUrl({ returnTo })} data-testid="login-entra">
              {t('entra')}
            </a>
          </Button>
        </>
      ) : null}
    </div>
  );
}
