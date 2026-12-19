'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';

/**
 * Bestätigungsdialog für zerstörerische oder folgenreiche Aktionen. Mit `requireText` muss der
 * Benutzer einen Wert eintippen (z. B. das CIDR des zu löschenden Prefix).
 * Gesteuert über `open`/`onOpenChange`; `onConfirm` darf asynchron sein – der Dialog bleibt bis
 * zum Ende offen und zeigt einen Spinner. Schließt, wenn `onConfirm` nicht wirft.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive = false,
  requireText,
  onConfirm,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
  confirmLabel?: ReactNode;
  cancelLabel?: ReactNode;
  destructive?: boolean;
  requireText?: string;
  onConfirm: () => void | Promise<void>;
  children?: ReactNode;
}) {
  const t = useTranslations('common.confirm');
  const [typed, setTyped] = useState('');
  const [pending, setPending] = useState(false);
  const blocked = requireText !== undefined && typed.trim() !== requireText;

  const confirm = async () => {
    setPending(true);
    try {
      await onConfirm();
      onOpenChange(false);
      setTyped('');
    } catch {
      // Der Aufrufer meldet den Fehler (z. B. über useServerAction); der Dialog bleibt offen.
    } finally {
      setPending(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) {
          onOpenChange(next);
          if (!next) setTyped('');
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title ?? t('title')}</AlertDialogTitle>
          {description ? <AlertDialogDescription>{description}</AlertDialogDescription> : null}
        </AlertDialogHeader>
        {children}
        {requireText !== undefined ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="confirm-dialog-text">
              {t('typeToConfirm', { value: requireText })}
            </Label>
            <Input
              id="confirm-dialog-text"
              className="ip-text"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{cancelLabel ?? t('cancel')}</AlertDialogCancel>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            disabled={blocked || pending}
            onClick={confirm}
          >
            {pending ? <Spinner data-icon="inline-start" aria-hidden /> : null}
            {confirmLabel ?? t('confirm')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
