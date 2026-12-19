'use client';

/**
 * Formularmuster (AP-05): react-hook-form + Zod (dieselben Schemata wie am Server) mit den
 * shadcn-Bausteinen `Field`, `FieldLabel`, `FieldDescription`, `FieldError`.
 *
 *   const { form, submit, pending, rootError } = useActionForm({ schema, action, defaultValues });
 *   <form onSubmit={submit} noValidate>
 *     <FormField control={form.control} name="cidr" label={t('cidr')} required>
 *       {({ field, inputProps }) => <CidrInput {...field} {...inputProps} />}
 *     </FormField>
 *     <FormRootError message={rootError} />
 *     <FormActions pending={pending} />
 *   </form>
 */
import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslations } from 'next-intl';
import { useCallback, useId, useState, type ReactNode } from 'react';
import {
  Controller,
  type ControllerFieldState,
  type ControllerRenderProps,
  type DefaultValues,
  type FieldPath,
  type FieldValues,
  type UseFormProps,
  type UseFormReturn,
  type Control,
  useForm,
} from 'react-hook-form';
import type { z } from 'zod';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import type { ProblemDetails } from '@/server/contracts/problem';
import { applyProblemToForm } from './apply-problem';
import { useFieldMessage, useProblemMessage } from './problem-message';
import {
  type ServerActionFn,
  type UseServerActionOptions,
  useServerAction,
} from './use-server-action';

// --- useZodForm ---------------------------------------------------------------------------

/**
 * `useForm` mit Zod-Resolver. Eingabe- und Ausgabetyp des Schemas dürfen sich unterscheiden
 * (Transformationen wie `cidrStringSchema`): Das Formular hält die Eingabe, `handleSubmit`
 * liefert die geparste Ausgabe.
 */
export function useZodForm<S extends z.ZodType<FieldValues, FieldValues>>(
  schema: S,
  props: Omit<UseFormProps<z.input<S>, unknown, z.output<S>>, 'resolver'> = {},
): UseFormReturn<z.input<S>, unknown, z.output<S>> {
  return useForm<z.input<S>, unknown, z.output<S>>({
    mode: 'onTouched',
    ...props,
    // Typ-Brücke: der Resolver erzeugt Eingabe- und Ausgabetyp aus demselben Schema.
    resolver: zodResolver(schema as never) as never,
  });
}

// --- useActionForm ------------------------------------------------------------------------

export interface UseActionFormOptions<S extends z.ZodType<FieldValues, FieldValues>, R> {
  schema: S;
  /** Server Action; erhält die geparste Ausgabe des Schemas (bzw. `mapInput` davon). */
  action: ServerActionFn<never, R>;
  defaultValues?: DefaultValues<z.input<S>>;
  /** Ausgabe des Schemas vor dem Aufruf umformen (z. B. `version` ergänzen). */
  mapInput?: (values: z.output<S>) => unknown;
  actionOptions?: UseServerActionOptions<R>;
}

/**
 * Formular + Server Action: validiert im Browser, ruft die Action, bildet `ProblemDetails.errors`
 * auf Felder ab und liefert übrige Fehler als `rootError`.
 */
export function useActionForm<S extends z.ZodType<FieldValues, FieldValues>, R>(
  options: UseActionFormOptions<S, R>,
) {
  const form = useZodForm(options.schema, { defaultValues: options.defaultValues });
  const [rootError, setRootError] = useState<string | null>(null);
  const problemText = useProblemMessage();
  const fieldText = useFieldMessage();
  const action = useServerAction<unknown, R>(options.action as ServerActionFn<unknown, R>, {
    ...options.actionOptions,
    silentErrors: true,
  });

  const submit = form.handleSubmit(async (values) => {
    setRootError(null);
    const input = options.mapInput ? options.mapInput(values) : values;
    const result = await action.run(input);
    if (!result.ok) {
      setRootError(applyProblemToForm(form, result.error, { problemText, fieldText }));
    }
  });

  return {
    form,
    submit,
    pending: action.pending || form.formState.isSubmitting,
    rootError,
    clearRootError: () => setRootError(null),
  };
}

// --- FormField ----------------------------------------------------------------------------

export interface FormFieldRenderProps<
  TValues extends FieldValues,
  TName extends FieldPath<TValues>,
> {
  field: ControllerRenderProps<TValues, TName>;
  fieldState: ControllerFieldState;
  /** Für das Eingabeelement: `id`, `aria-invalid`, `aria-describedby`, `aria-required`. */
  inputProps: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby': string | undefined;
    'aria-required': boolean | undefined;
  };
}

export function FormField<TValues extends FieldValues, TName extends FieldPath<TValues>>({
  control,
  name,
  label,
  description,
  required,
  optional,
  orientation,
  className,
  children,
}: {
  control: Control<TValues, unknown, never> | Control<TValues, unknown, FieldValues>;
  name: TName;
  label: ReactNode;
  description?: ReactNode;
  /** Pflichtfeld markieren (Stern + „Pflichtfeld“ für Screenreader). */
  required?: boolean;
  /** „optional“-Hinweis am Label. */
  optional?: boolean;
  orientation?: 'vertical' | 'horizontal';
  className?: string;
  children: (props: FormFieldRenderProps<TValues, TName>) => ReactNode;
}) {
  const t = useTranslations('common.form');
  const fieldText = useFieldMessage();
  const baseId = useId();
  const id = `${baseId}-${name}`;
  const descriptionId = description ? `${id}-description` : undefined;
  const errorId = `${id}-error`;

  return (
    <Controller
      control={control as Control<TValues>}
      name={name}
      render={({ field, fieldState }) => {
        const message = fieldState.error ? fieldText(fieldState.error) : null;
        const describedBy =
          [descriptionId, message ? errorId : undefined].filter(Boolean).join(' ') || undefined;
        return (
          <Field
            data-invalid={fieldState.invalid || undefined}
            orientation={orientation}
            className={className}
          >
            <FieldLabel htmlFor={id}>
              {label}
              {required ? (
                <>
                  <span aria-hidden className="text-destructive">
                    *
                  </span>
                  <span className="sr-only">{t('required')}</span>
                </>
              ) : null}
              {optional ? (
                <span className="font-normal text-muted-foreground">({t('optional')})</span>
              ) : null}
            </FieldLabel>
            {children({
              field,
              fieldState,
              inputProps: {
                id,
                'aria-invalid': fieldState.invalid,
                'aria-describedby': describedBy,
                'aria-required': required || undefined,
              },
            })}
            {description ? (
              <FieldDescription id={descriptionId}>{description}</FieldDescription>
            ) : null}
            {message ? <FieldError id={errorId}>{message}</FieldError> : null}
          </Field>
        );
      }}
    />
  );
}

// --- Fehler- und Aktionsbereich -----------------------------------------------------------

/** Formularweiter Fehler (nicht einem Feld zuordenbar), z. B. Konflikt oder fehlende Berechtigung. */
export function FormRootError({
  message,
  problem,
  className,
}: {
  message?: string | null;
  problem?: ProblemDetails | null;
  className?: string;
}) {
  const t = useTranslations('common.feedback');
  const problemText = useProblemMessage();
  const text = message ?? (problem ? problemText(problem) : null);
  if (!text) return null;
  return (
    <Alert variant="destructive" className={className} data-testid="form-root-error">
      <AlertTitle>{t('errorTitle')}</AlertTitle>
      <AlertDescription>
        {text}
        {problem?.instance ? (
          <span className="mt-1 block text-xs opacity-80">
            {t('reference', { id: problem.instance })}
          </span>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

/** Schaltflächenzeile unter einem Formular. */
export function FormActions({
  pending,
  submitLabel,
  onCancel,
  cancelLabel,
  disabled,
  className,
}: {
  pending?: boolean;
  submitLabel?: ReactNode;
  onCancel?: () => void;
  cancelLabel?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations('common.actions');
  return (
    <div className={cn('flex items-center justify-end gap-2', className)}>
      {onCancel ? (
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          {cancelLabel ?? t('cancel')}
        </Button>
      ) : null}
      <Button type="submit" disabled={pending || disabled} aria-busy={pending || undefined}>
        {pending ? <Spinner data-icon="inline-start" aria-hidden /> : null}
        {submitLabel ?? t('save')}
      </Button>
    </div>
  );
}

/** Callback-Hilfe: Server-Problem in ein Formular übertragen (für eigene Submit-Logik). */
export function useApplyProblem<TValues extends FieldValues>(form: UseFormReturn<TValues>) {
  const problemText = useProblemMessage();
  const fieldText = useFieldMessage();
  return useCallback(
    (problem: ProblemDetails) => applyProblemToForm(form, problem, { problemText, fieldText }),
    [form, problemText, fieldText],
  );
}
