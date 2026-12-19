'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { FormField, useActionForm } from '@/components/common/form';
import { type ActionFn, FormDialog } from '@/components/ipam/site/dialog-shell';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { createCustomerInputSchema } from '@/server/contracts/customers';
import type { CustomerStaffDto } from '@/server/contracts/customers';
import { CUSTOMER_STATUSES } from '@/server/contracts/enums';

const defaults = (customer?: CustomerStaffDto) => ({
  customerNo: customer?.customerNo ?? '',
  name: customer?.name ?? '',
  status: customer?.status ?? 'active',
  contactEmail: customer?.contactEmail ?? '',
  require2fa: customer?.require2fa ?? false,
  internalNote: customer?.internalNote ?? '',
});

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/**
 * Kunde anlegen oder bearbeiten – nur für Betreiber. Interne Notiz, Status und die
 * 2FA-Erzwingung gehören ausschließlich in diese Betreiberansicht (Kunden-DTOs enthalten sie nie).
 */
export function CustomerFormDialog({
  customer,
  action,
  trigger,
}: {
  customer?: CustomerStaffDto;
  action: ActionFn;
  trigger: ReactNode;
}) {
  const t = useTranslations('customers');
  const [open, setOpen] = useState(false);
  const editing = Boolean(customer);
  const { form, submit, pending, rootError, clearRootError } = useActionForm({
    schema: createCustomerInputSchema,
    action,
    defaultValues: defaults(customer),
    mapInput: (values) => (customer ? { id: customer.id, data: values } : values),
    actionOptions: {
      successMessage: editing ? t('toasts.updated') : t('toasts.created'),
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
          form.reset(defaults(customer));
          clearRootError();
        }
        setOpen(next);
      }}
      title={editing ? t('dialog.editTitle') : t('dialog.createTitle')}
      submitLabel={editing ? t('actions.edit') : t('actions.create')}
      pending={pending}
      rootError={rootError}
      onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-[1fr_2fr]">
        <FormField
          control={form.control}
          name="customerNo"
          label={t('fields.customerNo')}
          description={t('fields.customerNoHint')}
          required
        >
          {({ field, inputProps }) => (
            <Input
              {...field}
              {...inputProps}
              value={text(field.value)}
              maxLength={32}
              autoComplete="off"
              className="ip-text"
            />
          )}
        </FormField>
        <FormField control={form.control} name="name" label={t('fields.name')} required>
          {({ field, inputProps }) => (
            <Input {...field} {...inputProps} value={text(field.value)} maxLength={200} />
          )}
        </FormField>
      </div>
      <FormField
        control={form.control}
        name="status"
        label={t('fields.status')}
        description={t('fields.statusHint')}
      >
        {({ field, inputProps }) => (
          <NativeSelect {...field} {...inputProps} value={text(field.value)} className="w-full">
            {CUSTOMER_STATUSES.map((status) => (
              <NativeSelectOption key={status} value={status}>
                {t(`status.${status}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <FormField
        control={form.control}
        name="contactEmail"
        label={t('fields.contactEmail')}
        optional
      >
        {({ field, inputProps }) => (
          <Input
            {...field}
            {...inputProps}
            type="email"
            autoComplete="off"
            value={text(field.value)}
          />
        )}
      </FormField>
      <FormField
        control={form.control}
        name="require2fa"
        orientation="horizontal"
        label={t('fields.require2fa')}
        description={t('fields.require2faHint')}
      >
        {({ field, inputProps }) => (
          <Switch
            id={inputProps.id}
            aria-describedby={inputProps['aria-describedby']}
            checked={field.value === true}
            onCheckedChange={field.onChange}
            onBlur={field.onBlur}
            ref={field.ref}
          />
        )}
      </FormField>
      <FormField
        control={form.control}
        name="internalNote"
        label={t('fields.internalNote')}
        description={t('fields.internalNoteHint')}
        optional
      >
        {({ field, inputProps }) => (
          <Textarea {...field} {...inputProps} value={text(field.value)} rows={4} />
        )}
      </FormField>
    </FormDialog>
  );
}
