'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { useServerAction } from '@/components/common/use-server-action';
import { Button } from '@/components/ui/button';
import type { VpnAction } from './types';

/**
 * Knopf für eine einfache Aktion (Löschen, Standard setzen) – optional mit Bestätigungsdialog.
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
  /** Text des Bestätigungsdialogs; ohne Angabe wird sofort ausgeführt. */
  confirm?: string;
  successMessage: string;
  redirectTo?: string;
  variant?: 'outline' | 'destructive' | 'ghost';
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { run, pending } = useServerAction(action, {
    successMessage,
    refreshOnSuccess: !redirectTo,
    onSuccess: () => {
      if (redirectTo) router.push(redirectTo);
    },
  });
  const execute = async () => {
    const result = await run(input);
    // Dialog bleibt bei Fehlern offen (ConfirmDialog schließt nur ohne Ausnahme).
    if (!result.ok) throw new Error(result.error.code);
  };
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant={variant}
        disabled={pending}
        onClick={() => (confirm ? setOpen(true) : void run(input))}
      >
        {label}
      </Button>
      {confirm ? (
        <ConfirmDialog
          open={open}
          onOpenChange={setOpen}
          title={label}
          description={confirm}
          confirmLabel={label}
          destructive={variant === 'destructive'}
          onConfirm={execute}
        />
      ) : null}
    </>
  );
}
