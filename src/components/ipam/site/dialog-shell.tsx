'use client';

/**
 * Dialoghüllen der Stammdaten-Oberfläche (AP-13) auf Basis der gemeinsamen Bausteine aus
 * `@/components/common` (AP-05): `FormDialog` für Formulare (`useActionForm`) und
 * `ActionConfirmDialog` für Aktionen mit Bestätigung (`ConfirmDialog` + `useServerAction`).
 */
import type { ReactNode } from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormActions, FormRootError } from '@/components/common/form';
import { type ServerActionFn, useServerAction } from '@/components/common/use-server-action';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import type { ProblemDetails } from '@/server/contracts/problem';

/** Server Action (`authedAction`) aus Sicht einer Client-Komponente. */
export type ActionFn = ServerActionFn<never, unknown>;

/** Dialog um ein Formular. `onSubmit` kommt von `useActionForm().submit`. */
export function FormDialog({
  trigger,
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  pending,
  rootError,
  onSubmit,
  children,
}: {
  /** Schaltfläche, die den Dialog öffnet (als Element, damit Server-Seiten sie übergeben können). */
  trigger?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  submitLabel: string;
  pending: boolean;
  rootError: string | null;
  onSubmit: (event?: React.BaseSyntheticEvent) => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      {trigger ? <DialogTrigger asChild>{trigger}</DialogTrigger> : null}
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={onSubmit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
          <div className="grid max-h-[60vh] gap-4 overflow-y-auto px-0.5 py-0.5">{children}</div>
          <FormRootError message={rootError} />
          <FormActions
            pending={pending}
            submitLabel={submitLabel}
            onCancel={() => onOpenChange(false)}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Zeigt, woran das Löschen scheitert (`ProblemDetails.details.blockedBy`), als Aufzählung. */
export function BlockedList({
  problem,
  intro,
  outro,
  format,
}: {
  problem: ProblemDetails | null;
  intro: string;
  outro?: string;
  /** `null` blendet einen Eintrag aus. */
  format: (key: string, count: number) => string | null;
}) {
  const blockedBy = problem?.details?.blockedBy;
  if (!blockedBy || typeof blockedBy !== 'object') return null;
  const lines = Object.entries(blockedBy as Record<string, number>)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => format(key, count))
    .filter((line): line is string => Boolean(line));
  if (lines.length === 0) return null;
  return (
    <div className="text-sm" data-testid="blocked-list">
      <p>{intro}</p>
      <ul className="ml-4 list-disc">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {outro ? <p>{outro}</p> : null}
    </div>
  );
}

/**
 * Bestätigungsdialog, der eine Server Action ausführt. Schlägt sie fehl, bleibt der Dialog
 * offen und zeigt den Fehler (bei Abhängigkeiten mit Aufzählung).
 */
export function ActionConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  destructive,
  action,
  input,
  successMessage,
  onDone,
  blocked,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  action: ActionFn;
  input: unknown;
  successMessage: string;
  onDone?: (data: unknown) => void;
  blocked?: Omit<Parameters<typeof BlockedList>[0], 'problem'>;
}) {
  const runner = useServerAction<never, unknown>(action, {
    successMessage,
    refreshOnSuccess: true,
    silentErrors: true,
  });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (next) runner.reset();
        onOpenChange(next);
      }}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      destructive={destructive}
      onConfirm={async () => {
        const result = await runner.run(input as never);
        if (!result.ok) throw new Error(result.error.code);
        onDone?.(result.data);
      }}
    >
      <FormRootError problem={runner.error} />
      {blocked ? <BlockedList problem={runner.error} {...blocked} /> : null}
    </ConfirmDialog>
  );
}
