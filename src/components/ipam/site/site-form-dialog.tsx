'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { FormField, useActionForm } from '@/components/common/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { createSiteInputSchema } from '@/server/contracts/sites';
import type { SiteDto } from '@/server/contracts/sites';
import { type ActionFn, FormDialog } from './dialog-shell';

const defaults = (site?: SiteDto) => ({
  code: site?.code ?? '',
  name: site?.name ?? '',
  street: site?.street ?? '',
  zip: site?.zip ?? '',
  city: site?.city ?? '',
  country: site?.country ?? '',
  description: site?.description ?? '',
});

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/**
 * Standort anlegen (ohne `site`) oder bearbeiten. `action` ist die Server Action der Seite:
 * Anlegen erhält die Eingabe, Bearbeiten `{ id, data }`.
 */
export function SiteFormDialog({
  site,
  action,
  trigger,
}: {
  site?: SiteDto;
  action: ActionFn;
  trigger: ReactNode;
}) {
  const t = useTranslations('sites');
  const [open, setOpen] = useState(false);
  const editing = Boolean(site);
  const { form, submit, pending, rootError, clearRootError } = useActionForm({
    schema: createSiteInputSchema,
    action,
    defaultValues: defaults(site),
    mapInput: (values) => (site ? { id: site.id, data: values } : values),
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
          form.reset(defaults(site));
          clearRootError();
        }
        setOpen(next);
      }}
      title={editing ? t('dialog.editTitle') : t('dialog.createTitle')}
      description={editing ? undefined : t('dialog.createDescription')}
      submitLabel={editing ? t('actions.edit') : t('actions.create')}
      pending={pending}
      rootError={rootError}
      onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-[1fr_2fr]">
        <FormField
          control={form.control}
          name="code"
          label={t('fields.code')}
          description={t('fields.codeHint')}
          required
        >
          {({ field, inputProps }) => (
            <Input
              {...field}
              {...inputProps}
              value={text(field.value)}
              maxLength={16}
              autoComplete="off"
              className="ip-text"
            />
          )}
        </FormField>
        <FormField control={form.control} name="name" label={t('fields.name')} required>
          {({ field, inputProps }) => (
            <Input
              {...field}
              {...inputProps}
              value={text(field.value)}
              maxLength={100}
              autoComplete="off"
            />
          )}
        </FormField>
      </div>
      <FormField control={form.control} name="street" label={t('fields.street')} optional>
        {({ field, inputProps }) => (
          <Input {...field} {...inputProps} value={text(field.value)} maxLength={200} />
        )}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-[1fr_2fr_1fr]">
        <FormField control={form.control} name="zip" label={t('fields.zip')} optional>
          {({ field, inputProps }) => (
            <Input {...field} {...inputProps} value={text(field.value)} maxLength={16} />
          )}
        </FormField>
        <FormField control={form.control} name="city" label={t('fields.city')} optional>
          {({ field, inputProps }) => (
            <Input {...field} {...inputProps} value={text(field.value)} maxLength={100} />
          )}
        </FormField>
        <FormField
          control={form.control}
          name="country"
          label={t('fields.country')}
          description={t('fields.countryHint')}
          optional
        >
          {({ field, inputProps }) => (
            <Input {...field} {...inputProps} value={text(field.value)} maxLength={2} />
          )}
        </FormField>
      </div>
      <FormField control={form.control} name="description" label={t('fields.description')} optional>
        {({ field, inputProps }) => (
          <Textarea {...field} {...inputProps} value={text(field.value)} rows={3} />
        )}
      </FormField>
    </FormDialog>
  );
}
