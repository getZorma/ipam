'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import {
  type ActionFn,
  type FieldErrors,
  FormDialog,
  TextField,
  TextareaField,
  useActionRunner,
  validate,
} from '@/components/ipam/site/form-kit';
import { cidrStringSchema } from '@/server/contracts/common';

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
  /** Server Action `assignNetworkByCidrAction`; erhält `{ customerId, cidr, note }`. */
  action: ActionFn;
  trigger: ReactNode;
}) {
  const t = useTranslations('customers');
  const tAssign = useTranslations('assignments');
  const [open, setOpen] = useState(false);
  const [cidr, setCidr] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const runner = useActionRunner();

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setCidr('');
      setNote('');
      setErrors({});
      runner.reset();
    }
  }

  async function submit() {
    const checked = validate(cidrStringSchema, cidr);
    if (!checked.ok) {
      setErrors({ cidr: checked.errors[''] ?? 'invalid_cidr' });
      return;
    }
    setErrors({});
    const result = await runner.run(
      action,
      { customerId, cidr: checked.data, note },
      tAssign('toasts.assigned'),
    );
    if (result.ok) setOpen(false);
  }

  return (
    <>
      <FormDialog
        trigger={trigger}
        open={open}
        onOpenChange={onOpenChange}
        title={t('assignNetwork.title')}
        description={t('assignNetwork.description')}
        submitLabel={tAssign('actions.assign')}
        pending={runner.pending}
        problem={runner.problem}
        onSubmit={submit}
      >
        <TextField
          name="cidr"
          label={t('assignNetwork.cidr')}
          required
          mono
          value={cidr}
          onChange={setCidr}
          error={errors.cidr ?? runner.serverFieldErrors.cidr}
        />
        <TextareaField
          name="note"
          label={tAssign('dialog.note')}
          hint={tAssign('dialog.noteHint')}
          value={note}
          onChange={setNote}
          error={runner.serverFieldErrors.note}
        />
      </FormDialog>
    </>
  );
}
