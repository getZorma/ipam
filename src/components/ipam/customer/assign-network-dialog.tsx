'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { z } from 'zod';
import { FormField, useActionForm } from '@/components/common/form';
import { CidrInput } from '@/components/common/ip-input';
import { type ActionFn, FormDialog } from '@/components/ipam/site/dialog-shell';
import { Textarea } from '@/components/ui/textarea';
import { cidrStringSchema, optionalText } from '@/server/contracts/common';

const formSchema = z.strictObject({
  cidr: cidrStringSchema,
  note: optionalText(500).optional(),
});

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/**
 * „Netz zuweisen“ auf der Kundenseite: Das Netz wird per CIDR benannt (die Aktion sucht das
 * sichtbare Netz und weist es dem Kunden zu). Von den Netzseiten aus verwendet man stattdessen
 * `AssignCustomerDialog`, weil dort das Ziel feststeht.
 */
export function AssignNetworkDialog({
  customerId,
  action,
  trigger,
}: {
  customerId: number;
  /** `assignNetworkByCidrAction`; erhält `{ customerId, cidr, note }`. */
  action: ActionFn;
  trigger: ReactNode;
}) {
  const t = useTranslations('customers');
  const tAssign = useTranslations('assignments');
  const [open, setOpen] = useState(false);
  const { form, submit, pending, rootError, clearRootError } = useActionForm({
    schema: formSchema,
    action,
    defaultValues: { cidr: '', note: '' },
    mapInput: (values) => ({ customerId, ...values }),
    actionOptions: {
      successMessage: tAssign('toasts.assigned'),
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
          form.reset({ cidr: '', note: '' });
          clearRootError();
        }
        setOpen(next);
      }}
      title={t('assignNetwork.title')}
      description={t('assignNetwork.description')}
      submitLabel={tAssign('actions.assign')}
      pending={pending}
      rootError={rootError}
      onSubmit={submit}
    >
      <FormField control={form.control} name="cidr" label={t('assignNetwork.cidr')} required>
        {({ field, inputProps }) => (
          <CidrInput {...field} {...inputProps} value={text(field.value)} showError={false} />
        )}
      </FormField>
      <FormField
        control={form.control}
        name="note"
        label={tAssign('dialog.note')}
        description={tAssign('dialog.noteHint')}
        optional
      >
        {({ field, inputProps }) => (
          <Textarea {...field} {...inputProps} value={text(field.value)} rows={3} />
        )}
      </FormField>
    </FormDialog>
  );
}
