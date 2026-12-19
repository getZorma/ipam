'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { createSiteInputSchema } from '@/server/contracts/sites';
import type { SiteDto } from '@/server/contracts/sites';
import {
  type ActionFn,
  type FieldErrors,
  FormDialog,
  TextField,
  TextareaField,
  useActionRunner,
  validate,
} from './form-kit';

interface Values {
  code: string;
  name: string;
  street: string;
  zip: string;
  city: string;
  country: string;
  description: string;
}

const valuesOf = (site?: SiteDto): Values => ({
  code: site?.code ?? '',
  name: site?.name ?? '',
  street: site?.street ?? '',
  zip: site?.zip ?? '',
  city: site?.city ?? '',
  country: site?.country ?? '',
  description: site?.description ?? '',
});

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
  const [values, setValues] = useState<Values>(() => valuesOf(site));
  const [errors, setErrors] = useState<FieldErrors>({});
  const runner = useActionRunner();
  const editing = Boolean(site);

  const set = (key: keyof Values) => (value: string) => setValues((v) => ({ ...v, [key]: value }));
  const error = (key: keyof Values) => errors[key] ?? runner.serverFieldErrors[key];

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setValues(valuesOf(site));
      setErrors({});
      runner.reset();
    }
  }

  async function submit() {
    const checked = validate(createSiteInputSchema, values);
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    const result = await runner.run(
      action,
      editing ? { id: site!.id, data: checked.data } : checked.data,
      editing ? t('toasts.updated') : t('toasts.created'),
    );
    if (result.ok) setOpen(false);
  }

  return (
    <>
      <FormDialog
        trigger={trigger}
        open={open}
        onOpenChange={onOpenChange}
        title={editing ? t('dialog.editTitle') : t('dialog.createTitle')}
        description={editing ? undefined : t('dialog.createDescription')}
        submitLabel={editing ? t('actions.edit') : t('actions.create')}
        pending={runner.pending}
        problem={runner.problem}
        onSubmit={submit}
      >
        <div className="grid gap-4 sm:grid-cols-[1fr_2fr]">
          <TextField
            name="code"
            label={t('fields.code')}
            hint={t('fields.codeHint')}
            required
            mono
            maxLength={16}
            value={values.code}
            onChange={set('code')}
            error={error('code')}
          />
          <TextField
            name="name"
            label={t('fields.name')}
            required
            maxLength={100}
            value={values.name}
            onChange={set('name')}
            error={error('name')}
          />
        </div>
        <TextField
          name="street"
          label={t('fields.street')}
          maxLength={200}
          value={values.street}
          onChange={set('street')}
          error={error('street')}
        />
        <div className="grid gap-4 sm:grid-cols-[1fr_2fr_1fr]">
          <TextField
            name="zip"
            label={t('fields.zip')}
            maxLength={16}
            value={values.zip}
            onChange={set('zip')}
            error={error('zip')}
          />
          <TextField
            name="city"
            label={t('fields.city')}
            maxLength={100}
            value={values.city}
            onChange={set('city')}
            error={error('city')}
          />
          <TextField
            name="country"
            label={t('fields.country')}
            hint={t('fields.countryHint')}
            maxLength={2}
            value={values.country}
            onChange={set('country')}
            error={error('country')}
          />
        </div>
        <TextareaField
          name="description"
          label={t('fields.description')}
          value={values.description}
          onChange={set('description')}
          error={error('description')}
        />
      </FormDialog>
    </>
  );
}
