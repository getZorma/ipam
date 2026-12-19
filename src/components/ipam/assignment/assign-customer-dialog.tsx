'use client';

import { Unlink } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { z } from 'zod';
import { FormField, useActionForm } from '@/components/common/form';
import {
  type ActionFn,
  ActionConfirmDialog,
  FormDialog,
} from '@/components/ipam/site/dialog-shell';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { idSchema, optionalText } from '@/server/contracts/common';
import type { CustomerCustomerDto } from '@/server/contracts/customers';

/** Ziel einer Zuweisung: ein Netz (inkl. Teilbaum) oder eine Einzel-IP. */
export interface AssignmentTarget {
  type: 'prefix' | 'address';
  id: number;
  /** Anzeige, z. B. `10.1.2.0/24` oder `10.1.3.10`. */
  label: string;
}

const formSchema = z.strictObject({
  customerId: idSchema,
  note: optionalText(500).optional(),
});

const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

/**
 * Weist ein Netz oder eine Einzel-IP einem Kunden zu. Wird von der Kundenseite (AP-13) sowie
 * den Prefix- und Netzseiten (AP-11/AP-12) eingebunden; `action` ist
 * `assignCustomerAction` aus `@/app/(staff)/customers/assignment-actions` und erhält
 * `{ targetType, id, customerId, note }`. `customers` liefert `customerService.listAll()`.
 */
export function AssignCustomerDialog({
  target,
  customers,
  action,
  trigger,
}: {
  target: AssignmentTarget;
  customers: readonly Pick<CustomerCustomerDto, 'id' | 'customerNo' | 'name'>[];
  action: ActionFn;
  trigger: ReactNode;
}) {
  const t = useTranslations('assignments');
  const [open, setOpen] = useState(false);
  const { form, submit, pending, rootError, clearRootError } = useActionForm({
    schema: formSchema,
    action,
    defaultValues: { customerId: '', note: '' },
    mapInput: (values) => ({ targetType: target.type, id: target.id, ...values }),
    actionOptions: {
      successMessage: t('toasts.assigned'),
      refreshOnSuccess: true,
      onSuccess: () => setOpen(false),
    },
  });

  return (
    <FormDialog
      trigger={trigger}
      open={open}
      onOpenChange={(next) => {
        if (next) {
          form.reset({ customerId: '', note: '' });
          clearRootError();
        }
        setOpen(next);
      }}
      title={t('dialog.assignTitle')}
      description={t(
        target.type === 'prefix'
          ? 'dialog.assignPrefixDescription'
          : 'dialog.assignAddressDescription',
        { target: target.label },
      )}
      submitLabel={t('actions.assign')}
      pending={pending}
      rootError={rootError}
      onSubmit={submit}
    >
      {customers.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('dialog.noCustomers')}</p>
      ) : (
        <FormField control={form.control} name="customerId" label={t('dialog.customer')} required>
          {({ field, inputProps }) => (
            <NativeSelect {...field} {...inputProps} value={text(field.value)} className="w-full">
              <NativeSelectOption value="">{t('dialog.customerPlaceholder')}</NativeSelectOption>
              {customers.map((c) => (
                <NativeSelectOption key={c.id} value={String(c.id)}>
                  {c.customerNo} – {c.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
      )}
      <FormField
        control={form.control}
        name="note"
        label={t('dialog.note')}
        description={t('dialog.noteHint')}
        optional
      >
        {({ field, inputProps }) => (
          <Textarea {...field} {...inputProps} value={text(field.value)} rows={3} />
        )}
      </FormField>
    </FormDialog>
  );
}

/**
 * Schaltfläche „Zuweisung beenden“ mit Bestätigung. `action` ist `releaseCustomerAction`;
 * sie erhält `{ targetType, id }`.
 */
export function ReleaseAssignmentButton({
  target,
  customerName,
  action,
  variant = 'outline',
  size = 'sm',
}: {
  target: AssignmentTarget;
  customerName?: string;
  action: ActionFn;
  variant?: 'outline' | 'ghost' | 'destructive';
  size?: 'sm' | 'default';
}) {
  const t = useTranslations('assignments');
  const [open, setOpen] = useState(false);
  const description = t(
    target.type === 'prefix'
      ? 'dialog.releasePrefixDescription'
      : 'dialog.releaseAddressDescription',
    { target: target.label },
  );
  return (
    <>
      <Button variant={variant} size={size} onClick={() => setOpen(true)}>
        <Unlink aria-hidden />
        {t('actions.release')}
      </Button>
      <ActionConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t('dialog.releaseTitle')}
        description={
          customerName
            ? `${description} ${t('dialog.currentCustomer', { customer: customerName })}`
            : description
        }
        confirmLabel={t('actions.release')}
        destructive
        action={action}
        input={{ targetType: target.type, id: target.id }}
        successMessage={t('toasts.released')}
      />
    </>
  );
}
