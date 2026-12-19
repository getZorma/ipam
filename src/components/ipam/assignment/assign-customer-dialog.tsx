'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import {
  type ActionFn,
  ConfirmActionDialog,
  FormDialog,
  SelectField,
  TextareaField,
  useActionRunner,
} from '@/components/ipam/site/form-kit';
import type { CustomerCustomerDto } from '@/server/contracts/customers';

/** Ziel einer Zuweisung: ein Netz (inkl. Teilbaum) oder eine Einzel-IP. */
export interface AssignmentTarget {
  type: 'prefix' | 'address';
  id: number;
  /** Anzeige, z. B. `10.1.2.0/24` oder `10.1.3.10`. */
  label: string;
}

/**
 * Weist ein Netz oder eine Einzel-IP einem Kunden zu. Wird von der Kundenseite (AP-13) sowie
 * den Prefix- und Netzseiten (AP-11/AP-12) eingebunden; `action` ist die Server Action
 * `assignCustomerAction` (`/customers/assignment-actions`) und erhält
 * `{ targetType, id, customerId, note }`.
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
  const [customerId, setCustomerId] = useState('');
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  const runner = useActionRunner();

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setCustomerId('');
      setNote('');
      setMissing(false);
      runner.reset();
    }
  }

  async function submit() {
    if (!customerId) {
      setMissing(true);
      return;
    }
    const result = await runner.run(
      action,
      { targetType: target.type, id: target.id, customerId: Number(customerId), note },
      t('toasts.assigned'),
    );
    if (result.ok) setOpen(false);
  }

  return (
    <>
      <FormDialog
        trigger={trigger}
        open={open}
        onOpenChange={onOpenChange}
        title={t('dialog.assignTitle')}
        description={t(
          target.type === 'prefix'
            ? 'dialog.assignPrefixDescription'
            : 'dialog.assignAddressDescription',
          { target: target.label },
        )}
        submitLabel={t('actions.assign')}
        pending={runner.pending}
        problem={runner.problem}
        onSubmit={submit}
      >
        {customers.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('dialog.noCustomers')}</p>
        ) : (
          <SelectField
            name="customerId"
            label={t('dialog.customer')}
            required
            value={customerId}
            onChange={(value) => {
              setCustomerId(value);
              setMissing(false);
            }}
            error={missing ? 'required' : runner.serverFieldErrors.customerId}
            placeholder={t('dialog.customerPlaceholder')}
            options={customers.map((c) => ({
              value: String(c.id),
              label: `${c.customerNo} – ${c.name}`,
            }))}
          />
        )}
        <TextareaField
          name="note"
          label={t('dialog.note')}
          hint={t('dialog.noteHint')}
          value={note}
          onChange={setNote}
          error={runner.serverFieldErrors.note}
        />
      </FormDialog>
    </>
  );
}

/** Beendet die Zuweisung eines Netzes oder einer Einzel-IP (mit Bestätigung). */
export function ReleaseAssignmentDialog({
  target,
  customerName,
  action,
  trigger,
}: {
  target: AssignmentTarget;
  customerName?: string;
  /** Server Action `releaseCustomerAction`; erhält `{ targetType, id }`. */
  action: ActionFn;
  trigger: ReactNode;
}) {
  const t = useTranslations('assignments');
  const [open, setOpen] = useState(false);
  const runner = useActionRunner();

  async function confirm() {
    const result = await runner.run(
      action,
      { targetType: target.type, id: target.id },
      t('toasts.released'),
    );
    if (result.ok) setOpen(false);
  }

  const description = t(
    target.type === 'prefix'
      ? 'dialog.releasePrefixDescription'
      : 'dialog.releaseAddressDescription',
    { target: target.label },
  );

  return (
    <ConfirmActionDialog
      trigger={trigger}
      open={open}
      onOpenChange={(next) => {
        if (next) runner.reset();
        setOpen(next);
      }}
      title={t('dialog.releaseTitle')}
      description={
        customerName
          ? `${description} ${t('dialog.currentCustomer', { customer: customerName })}`
          : description
      }
      confirmLabel={t('actions.release')}
      destructive
      pending={runner.pending}
      problem={runner.problem}
      onConfirm={confirm}
    />
  );
}
