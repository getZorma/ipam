'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import {
  type ActionFn,
  type FieldErrors,
  FormDialog,
  SelectField,
  TextField,
  TextareaField,
  useActionRunner,
  validate,
} from '@/components/ipam/site/form-kit';
import { createVlanInputSchema } from '@/server/contracts/sites';
import type { SiteRef, VlanDto } from '@/server/contracts/sites';

interface Values {
  siteId: string;
  vid: string;
  name: string;
  description: string;
}

const valuesOf = (vlan: VlanDto | undefined, siteId: number | undefined): Values => ({
  siteId: String(vlan?.site.id ?? siteId ?? ''),
  vid: vlan ? String(vlan.vid) : '',
  name: vlan?.name ?? '',
  description: vlan?.description ?? '',
});

/**
 * VLAN anlegen (ohne `vlan`) oder bearbeiten. Beim Anlegen wählt man den Standort aus `sites`
 * (oder er ist über `siteId` vorgegeben); beim Bearbeiten ist er nicht änderbar.
 */
export function VlanFormDialog({
  vlan,
  sites,
  siteId,
  action,
  trigger,
}: {
  vlan?: VlanDto;
  sites: readonly SiteRef[];
  /** Vorgegebener Standort (Reiter „VLANs“ am Standort). */
  siteId?: number;
  action: ActionFn;
  trigger: ReactNode;
}) {
  const t = useTranslations('vlans');
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Values>(() => valuesOf(vlan, siteId));
  const [errors, setErrors] = useState<FieldErrors>({});
  const runner = useActionRunner();
  const editing = Boolean(vlan);

  const set = (key: keyof Values) => (value: string) => setValues((v) => ({ ...v, [key]: value }));
  const error = (key: keyof Values) => errors[key] ?? runner.serverFieldErrors[key];

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setValues(valuesOf(vlan, siteId));
      setErrors({});
      runner.reset();
    }
  }

  async function submit() {
    // Beim Bearbeiten steht der Standort nicht zur Wahl; das Schema verlangt ihn trotzdem.
    const checked = validate(createVlanInputSchema, {
      ...values,
      siteId: editing ? vlan!.site.id : values.siteId,
    });
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    const { siteId: _siteId, ...data } = checked.data;
    const result = await runner.run(
      action,
      editing ? { id: vlan!.id, data } : checked.data,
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
        description={editing ? t('dialog.editDescription') : undefined}
        submitLabel={editing ? t('actions.edit') : t('actions.create')}
        pending={runner.pending}
        problem={runner.problem}
        onSubmit={submit}
      >
        <SelectField
          name="siteId"
          label={t('fields.site')}
          required
          disabled={editing || siteId !== undefined}
          value={values.siteId}
          onChange={set('siteId')}
          error={error('siteId')}
          placeholder={editing ? undefined : ''}
          options={
            editing
              ? [{ value: String(vlan!.site.id), label: `${vlan!.site.code} – ${vlan!.site.name}` }]
              : sites.map((s) => ({ value: String(s.id), label: `${s.code} – ${s.name}` }))
          }
        />
        <div className="grid gap-4 sm:grid-cols-[1fr_2fr]">
          <TextField
            name="vid"
            label={t('fields.vid')}
            hint={t('fields.vidHint')}
            required
            type="number"
            inputMode="numeric"
            value={values.vid}
            onChange={set('vid')}
            error={error('vid')}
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
