'use client';
/**
 * Step-up-Dialog (AP-B3). Meldet sich bei `@/lib/client/reauth` an; `useServerAction()` öffnet ihn
 * bei `reauth_required` und wiederholt die Aktion nach erfolgreicher Bestätigung genau einmal.
 */
import { usePathname, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { registerReauthHandler } from '@/lib/client/reauth';
import type { ActionResult } from '@/server/contracts/problem';

type ReauthAction = (input: {
  password: string;
  code?: string;
}) => Promise<ActionResult<{ ok: boolean }>>;

export function ReauthDialog({
  method,
  action,
}: {
  /** `entra`: Bestätigung über Microsoft (Redirect); sonst Passwort (+ Code). */
  method: 'password' | 'entra';
  action: ReauthAction;
}) {
  const t = useTranslations('account.reauth');
  const tErrors = useTranslations('errors');
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolver = useRef<((confirmed: boolean) => void) | null>(null);

  useEffect(
    () =>
      registerReauthHandler(
        () =>
          new Promise<boolean>((resolve) => {
            resolver.current?.(false);
            resolver.current = resolve;
            setPassword('');
            setCode('');
            setError(null);
            setOpen(true);
          }),
      ),
    [],
  );

  const settle = (confirmed: boolean) => {
    resolver.current?.(confirmed);
    resolver.current = null;
    setOpen(false);
    setPassword('');
    setCode('');
  };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const result = await action({ password, ...(code.trim() ? { code: code.trim() } : {}) });
      if (result.ok && result.data.ok) settle(true);
      else setError(result.ok ? t('failed') : tErrors(result.error.code));
    } finally {
      setPending(false);
    }
  }

  function viaEntra() {
    const query = searchParams.toString();
    const returnTo = `${pathname}${query ? `?${query}` : ''}`;
    resolver.current?.(false);
    resolver.current = null;
    // Route Handler mit externem Redirect (Entra) – volle Navigation, kein Client-Routing.
    const target = new URL('/api/auth/entra/start', window.location.origin);
    target.searchParams.set('reauth', '1');
    target.searchParams.set('returnTo', returnTo);
    window.location.assign(target.href);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : settle(false))}>
      <DialogContent data-testid="reauth-dialog">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        {method === 'entra' ? (
          <DialogFooter>
            <Button onClick={viaEntra}>{t('entra')}</Button>
          </DialogFooter>
        ) : (
          <form className="flex flex-col gap-4" onSubmit={submit}>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="reauth-password">{t('password')}</Label>
              <Input
                id="reauth-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="reauth-code">{t('code')}</Label>
              <Input
                id="reauth-code"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                maxLength={32}
              />
            </div>
            {error ? (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="submit" disabled={pending || !password}>
                {t('submit')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
