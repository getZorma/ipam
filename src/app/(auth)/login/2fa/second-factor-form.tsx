'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState, useTransition } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { verifySecondFactorAction } from '../actions';

const ACCOUNT_SECURITY_PATH = '/account/security';

export function SecondFactorForm({ returnTo }: { returnTo?: string }) {
  const t = useTranslations('auth.secondFactor');
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const code = String(new FormData(formElement).get('code') ?? '').trim();
    setError(null);

    startTransition(async () => {
      let result: Awaited<ReturnType<typeof verifySecondFactorAction>>;
      try {
        result = await verifySecondFactorAction({ code, ...(returnTo ? { returnTo } : {}) });
      } catch {
        setError(t('failed'));
        return;
      }
      if (!result.ok) {
        setError(t('failed'));
        return;
      }
      const outcome = result.data;
      switch (outcome.status) {
        case 'ok':
          router.replace(outcome.redirectTo);
          return;
        case 'password_change_required':
          router.replace(`${ACCOUNT_SECURITY_PATH}?change=password`);
          return;
        case 'mfa_setup_required':
          router.replace(`${ACCOUNT_SECURITY_PATH}?setup=totp`);
          return;
        default:
          setError(t('failed'));
          formElement.reset();
          // Nach fünf Fehlversuchen ist der Login-Vorgang verworfen: Die Seite leitet dann
          // beim Neuladen zum Login zurück.
          router.refresh();
      }
    });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={onSubmit} noValidate>
      {error ? (
        <Alert variant="destructive" role="alert" data-testid="second-factor-error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-col gap-2">
        <Label htmlFor="second-factor-code">{t('code')}</Label>
        <Input
          id="second-factor-code"
          name="code"
          inputMode="text"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={32}
          required
          autoFocus
          disabled={pending}
          aria-invalid={error ? true : undefined}
        />
      </div>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? t('submitting') : t('submit')}
      </Button>
    </form>
  );
}
