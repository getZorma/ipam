'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import {
  type ActionFn,
  type FieldErrors,
  FormDialog,
  SelectField,
  SwitchField,
  TextField,
  TextareaField,
  useActionRunner,
  validate,
} from '@/components/ipam/site/form-kit';
import { createCustomerInputSchema } from '@/server/contracts/customers';
import type { CustomerStaffDto } from '@/server/contracts/customers';
import { CUSTOMER_STATUSES } from '@/server/contracts/enums';

interface Values {
  customerNo: string;
  name: string;
  status: string;
  contactEmail: string;
  require2fa: boolean;
  internalNote: string;
}

const valuesOf = (customer?: CustomerStaffDto): Values => ({
  customerNo: customer?.customerNo ?? '',
  name: customer?.name ?? '',
  status: customer?.status ?? 'active',
  contactEmail: customer?.contactEmail ?? '',
  require2fa: customer?.require2fa ?? false,
  internalNote: customer?.internalNote ?? '',
});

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
  const [values, setValues] = useState<Values>(() => valuesOf(customer));
  const [errors, setErrors] = useState<FieldErrors>({});
  const runner = useActionRunner();
  const editing = Boolean(customer);

  const set =
    <K extends keyof Values>(key: K) =>
    (value: Values[K]) =>
      setValues((v) => ({ ...v, [key]: value }));
  const error = (key: keyof Values) => errors[key] ?? runner.serverFieldErrors[key];

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setValues(valuesOf(customer));
      setErrors({});
      runner.reset();
    }
  }

  async function submit() {
    const checked = validate(createCustomerInputSchema, values);
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    const result = await runner.run(
      action,
      editing ? { id: customer!.id, data: checked.data } : checked.data,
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
        submitLabel={editing ? t('actions.edit') : t('actions.create')}
        pending={runner.pending}
        problem={runner.problem}
        onSubmit={submit}
      >
        <div className="grid gap-4 sm:grid-cols-[1fr_2fr]">
          <TextField
            name="customerNo"
            label={t('fields.customerNo')}
            hint={t('fields.customerNoHint')}
            required
            mono
            maxLength={32}
            value={values.customerNo}
            onChange={set('customerNo')}
            error={error('customerNo')}
          />
          <TextField
            name="name"
            label={t('fields.name')}
            required
            maxLength={200}
            value={values.name}
            onChange={set('name')}
            error={error('name')}
          />
        </div>
        <SelectField
          name="status"
          label={t('fields.status')}
          hint={t('fields.statusHint')}
          value={values.status}
          onChange={set('status')}
          error={error('status')}
          options={CUSTOMER_STATUSES.map((status) => ({
            value: status,
            label: t(`status.${status}`),
          }))}
        />
        <TextField
          name="contactEmail"
          label={t('fields.contactEmail')}
          type="email"
          autoComplete="off"
          value={values.contactEmail}
          onChange={set('contactEmail')}
          error={error('contactEmail')}
        />
        <SwitchField
          name="require2fa"
          label={t('fields.require2fa')}
          hint={t('fields.require2faHint')}
          checked={values.require2fa}
          onChange={set('require2fa')}
        />
        <TextareaField
          name="internalNote"
          label={t('fields.internalNote')}
          hint={t('fields.internalNoteHint')}
          rows={4}
          value={values.internalNote}
          onChange={set('internalNote')}
          error={error('internalNote')}
        />
      </FormDialog>
    </>
  );
}
