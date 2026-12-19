'use client';

/**
 * Formularbausteine der Stammdaten-Oberfläche (AP-13).
 *
 * Überbrückung bis AP-05 (`src/components/common`) gemergt ist: kleine Felder, Dialoge und ein
 * Hook, der Server Actions ausführt, Fehler aus `ProblemDetails` abbildet und die Seite neu lädt.
 * Nach dem Merge von AP-05 können die Stammdaten-Dialoge auf dessen Bausteine umgestellt werden;
 * die Props der fachlichen Dialoge bleiben davon unberührt.
 */
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type FormEvent, type ReactNode, useId, useState } from 'react';
import { toast } from 'sonner';
import type { z } from 'zod';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import type { ActionResult, ProblemDetails } from '@/server/contracts/problem';

/** Server Action (`authedAction`) aus Sicht einer Client-Komponente. */
export type ActionFn = (input: unknown) => Promise<ActionResult<unknown>>;

const UNEXPECTED: ProblemDetails = {
  type: 'urn:zorma-ipam:problem:internal',
  title: 'internal',
  status: 500,
  code: 'internal',
};

export type FieldErrors = Record<string, string>;

/** Validiert Formularwerte mit dem Vertragsschema; liefert Daten oder Fehler je Feld. */
export function validate<S extends z.ZodType>(
  schema: S,
  values: unknown,
): { ok: true; data: z.output<S> } | { ok: false; errors: FieldErrors } {
  const parsed = schema.safeParse(values);
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: FieldErrors = {};
  for (const issue of parsed.error.issues) {
    const path = issue.path.join('.');
    errors[path] ??= issue.message;
  }
  return { ok: false, errors };
}

/** Führt Server Actions aus: Toast bei Erfolg, `ProblemDetails` bei Fehlern, danach Seite neu laden. */
export function useActionRunner() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);

  async function run<R = unknown>(
    action: ActionFn,
    input: unknown,
    successMessage?: string,
  ): Promise<{ ok: true; data: R } | { ok: false }> {
    setPending(true);
    setProblem(null);
    try {
      const result = await action(input);
      if (result.ok) {
        if (successMessage) toast.success(successMessage);
        router.refresh();
        return { ok: true, data: result.data as R };
      }
      setProblem(result.error);
      return { ok: false };
    } catch {
      setProblem(UNEXPECTED);
      return { ok: false };
    } finally {
      setPending(false);
    }
  }

  return {
    run,
    pending,
    problem,
    reset: () => setProblem(null),
    /** Fehler der Gegenseite je Feldpfad (`ProblemDetails.errors`). */
    serverFieldErrors: Object.fromEntries(
      (problem?.errors ?? []).map((e) => [e.path, e.message]),
    ) as FieldErrors,
  };
}

/** Fehlermeldung zum Fehlercode; bei Abhängigkeiten (`details.blockedBy`) mit Aufzählung. */
export function ProblemAlert({
  problem,
  blockers,
}: {
  problem: ProblemDetails | null;
  /** Formatiert `blockedBy[key] = count` zu einem Satz; `null` blendet den Eintrag aus. */
  blockers?: {
    intro: string;
    outro?: string;
    format: (key: string, count: number) => string | null;
  };
}) {
  const t = useTranslations('errors');
  if (!problem) return null;
  const blockedBy = problem.details?.blockedBy;
  const items =
    blockers && blockedBy && typeof blockedBy === 'object'
      ? Object.entries(blockedBy as Record<string, number>)
          .filter(([, count]) => count > 0)
          .map(([key, count]) => blockers.format(key, count))
          .filter((line): line is string => Boolean(line))
      : [];
  return (
    <Alert variant="destructive">
      <AlertDescription>
        <p>{t(problem.code)}</p>
        {items.length > 0 && blockers ? (
          <div className="mt-1">
            <p>{blockers.intro}</p>
            <ul className="ml-4 list-disc">
              {items.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {blockers.outro ? <p>{blockers.outro}</p> : null}
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function fieldMessage(message: string | undefined, fallback: string) {
  if (!message) return undefined;
  // Codes aus den Vertragsschemata (`invalid_site_code`) sind keine Anzeigetexte.
  return /^[a-z0-9_]+$/.test(message) ? fallback : message;
}

interface BaseFieldProps {
  name: string;
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  disabled?: boolean;
}

export function TextField({
  name,
  label,
  hint,
  error,
  required,
  disabled,
  value,
  onChange,
  type = 'text',
  inputMode,
  autoComplete = 'off',
  maxLength,
  mono,
}: BaseFieldProps & {
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'email' | 'number';
  inputMode?: 'text' | 'numeric' | 'email';
  autoComplete?: string;
  maxLength?: number;
  mono?: boolean;
}) {
  const t = useTranslations('errors');
  const id = useId();
  const message = fieldMessage(error, t('validation_failed'));
  return (
    <Field data-invalid={Boolean(message)}>
      <FieldLabel htmlFor={id}>
        {label}
        {required ? <span aria-hidden> *</span> : null}
      </FieldLabel>
      <Input
        id={id}
        name={name}
        type={type}
        inputMode={inputMode}
        autoComplete={autoComplete}
        value={value}
        maxLength={maxLength}
        required={required}
        disabled={disabled}
        aria-invalid={Boolean(message)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className={mono ? 'font-mono' : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint ? <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription> : null}
      <FieldError>{message}</FieldError>
    </Field>
  );
}

export function TextareaField({
  name,
  label,
  hint,
  error,
  disabled,
  value,
  onChange,
  rows = 3,
}: BaseFieldProps & { value: string; onChange: (value: string) => void; rows?: number }) {
  const t = useTranslations('errors');
  const id = useId();
  const message = fieldMessage(error, t('validation_failed'));
  return (
    <Field data-invalid={Boolean(message)}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Textarea
        id={id}
        name={name}
        rows={rows}
        value={value}
        disabled={disabled}
        aria-invalid={Boolean(message)}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      <FieldError>{message}</FieldError>
    </Field>
  );
}

export function SelectField({
  name,
  label,
  hint,
  error,
  required,
  disabled,
  value,
  onChange,
  options,
  placeholder,
}: BaseFieldProps & {
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  placeholder?: string;
}) {
  const t = useTranslations('errors');
  const id = useId();
  const message = fieldMessage(error, t('validation_failed'));
  return (
    <Field data-invalid={Boolean(message)}>
      <FieldLabel htmlFor={id}>
        {label}
        {required ? <span aria-hidden> *</span> : null}
      </FieldLabel>
      <NativeSelect
        id={id}
        name={name}
        value={value}
        disabled={disabled}
        required={required}
        aria-invalid={Boolean(message)}
        className="w-full"
        onChange={(event) => onChange(event.target.value)}
      >
        {placeholder !== undefined ? (
          <NativeSelectOption value="">{placeholder}</NativeSelectOption>
        ) : null}
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      <FieldError>{message}</FieldError>
    </Field>
  );
}

export function SwitchField({
  name,
  label,
  hint,
  disabled,
  checked,
  onChange,
}: Omit<BaseFieldProps, 'error' | 'required'> & {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <Field orientation="horizontal">
      <Switch
        id={id}
        name={name}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
      <div className="flex flex-col gap-0.5">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      </div>
    </Field>
  );
}

/** Dialog mit Formular: Abbrechen/Speichern, Fehleranzeige, gesperrt während der Aktion. */
export function FormDialog({
  trigger,
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  pending,
  problem,
  onSubmit,
  children,
  blockers,
}: {
  /** Schaltfläche, die den Dialog öffnet (als Element, damit Server-Seiten sie übergeben können). */
  trigger?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  submitLabel: string;
  pending: boolean;
  problem: ProblemDetails | null;
  onSubmit: () => void;
  children: ReactNode;
  blockers?: Parameters<typeof ProblemAlert>[0]['blockers'];
}) {
  const t = useTranslations('common.actions');
  function submit(event: FormEvent) {
    event.preventDefault();
    onSubmit();
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {trigger ? <DialogTrigger asChild>{trigger}</DialogTrigger> : null}
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
          <div className="grid max-h-[60vh] gap-4 overflow-y-auto px-0.5 py-0.5">{children}</div>
          <ProblemAlert problem={problem} blockers={blockers} />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={pending}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Bestätigungsdialog für Löschen/Wiederherstellen; zeigt Fehler (z. B. Abhängigkeiten) im Dialog. */
export function ConfirmActionDialog({
  trigger,
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  destructive,
  pending,
  problem,
  onConfirm,
  blockers,
}: {
  trigger?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  pending: boolean;
  problem: ProblemDetails | null;
  onConfirm: () => void;
  blockers?: Parameters<typeof ProblemAlert>[0]['blockers'];
}) {
  const t = useTranslations('common.actions');
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      {trigger ? <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger> : null}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <ProblemAlert problem={problem} blockers={blockers} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? 'destructive' : 'default'}
            disabled={pending}
            onClick={(event) => {
              // Der Dialog bleibt offen, bis die Aktion gelungen ist (Fehler erscheinen darin).
              event.preventDefault();
              onConfirm();
            }}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
