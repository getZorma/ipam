'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { FormField, useActionForm } from '@/components/common/form';
import { type ActionFn, FormDialog } from '@/components/ipam/site/dialog-shell';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { createVlanInputSchema } from '@/server/contracts/sites';
import type { SiteRef, VlanDto } from '@/server/contracts/sites';

const defaults = (vlan: VlanDto | undefined, siteId: number | undefined) => ({
  siteId: vlan?.site.id ?? siteId ?? '',
  vid: vlan ? String(vlan.vid) : '',
  name: vlan?.name ?? '',
  description: vlan?.description ?? '',
});

const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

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
  const editing = Boolean(vlan);
  const { form, submit, pending, rootError, clearRootError } = useActionForm({
    schema: createVlanInputSchema,
    action,
    defaultValues: defaults(vlan, siteId),
    // Beim Bearbeiten ist der Standort unveränderlich und gehört nicht in `data`.
    mapInput: ({ siteId: _siteId, ...data }) =>
      vlan ? { id: vlan.id, data } : { siteId: _siteId, ...data },
    actionOptions: {
      successMessage: editing ? t('toasts.updated') : t('toasts.created'),
      refreshOnSuccess: true,
      onSuccess: () => setOpen(false),
    },
  });
  const options = editing ? [vlan!.site] : sites;

  return (
    <FormDialog
      trigger={trigger}
      open={open}
      onOpenChange={(next) => {
        if (next) {
          form.reset(defaults(vlan, siteId));
          clearRootError();
        }
        setOpen(next);
      }}
      title={editing ? t('dialog.editTitle') : t('dialog.createTitle')}
      description={editing ? t('dialog.editDescription') : undefined}
      submitLabel={editing ? t('actions.edit') : t('actions.create')}
      pending={pending}
      rootError={rootError}
      onSubmit={submit}
    >
      <FormField control={form.control} name="siteId" label={t('fields.site')} required>
        {({ field, inputProps }) => (
          <NativeSelect
            {...field}
            {...inputProps}
            value={text(field.value)}
            disabled={editing || siteId !== undefined}
            className="w-full"
          >
            {editing ? null : <NativeSelectOption value="" />}
            {options.map((s) => (
              <NativeSelectOption key={s.id} value={String(s.id)}>
                {s.code} – {s.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-[1fr_2fr]">
        <FormField
          control={form.control}
          name="vid"
          label={t('fields.vid')}
          description={t('fields.vidHint')}
          required
        >
          {({ field, inputProps }) => (
            <Input
              {...field}
              {...inputProps}
              value={text(field.value)}
              inputMode="numeric"
              autoComplete="off"
              className="ip-text"
            />
          )}
        </FormField>
        <FormField control={form.control} name="name" label={t('fields.name')} required>
          {({ field, inputProps }) => (
            <Input {...field} {...inputProps} value={text(field.value)} maxLength={100} />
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
