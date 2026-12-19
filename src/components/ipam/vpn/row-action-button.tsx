'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { VpnAction } from './types';

/**
 * Knopf für eine einfache Aktion (Löschen, Standard setzen) mit Rückfrage und Fehler-Toast.
 * Nach Erfolg: `redirectTo` oder Seite neu laden.
 */
export function RowActionButton({
  action,
  input,
  label,
  confirm,
  successMessage,
  redirectTo,
  variant = 'outline',
}: {
  action: VpnAction<unknown>;
  input: Record<string, unknown>;
  label: string;
  confirm?: string;
  successMessage: string;
  redirectTo?: string;
  variant?: 'outline' | 'destructive' | 'ghost';
}) {
  const te = useTranslations('errors');
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      disabled={pending}
      onClick={() => {
        if (confirm && !window.confirm(confirm)) return;
        startTransition(async () => {
          const result = await action(input);
          if (!result.ok) {
            toast.error(te.has(result.error.code) ? te(result.error.code) : result.error.title, {
              description: result.error.detail,
            });
            return;
          }
          toast.success(successMessage);
          if (redirectTo) router.push(redirectTo);
          router.refresh();
        });
      }}
    >
      {label}
    </Button>
  );
}
