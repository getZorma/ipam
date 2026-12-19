'use client';

import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { FormActions, FormField, FormRootError, useActionForm } from '@/components/common/form';
import { CidrInput } from '@/components/common/ip-input';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { VpnAction } from './types';

/** Formularwerte (Strings aus den Feldern); der Server prüft mit `createVpnPoolInputSchema`. */
const poolFormSchema = z.object({
  name: z.string().trim().min(1).max(100),
  prefixId: z.string().trim().regex(/^\d*$/),
  cidr: z.string().trim(),
  allocPrefixLen: z.string().trim().regex(/^\d+$/),
  isDefault: z.boolean(),
  description: z.string().trim().max(500),
});

/** Pool anlegen: bestehender Container (Prefix-ID) oder neuer Container (CIDR). */
export function PoolForm({ createAction }: { createAction: VpnAction<{ id: number }> }) {
  const t = useTranslations('vpn.pool');
  const tc = useTranslations('common.actions');
  const { form, submit, pending, rootError } = useActionForm({
    schema: poolFormSchema,
    action: createAction,
    defaultValues: {
      name: '',
      prefixId: '',
      cidr: '',
      allocPrefixLen: '31',
      isDefault: false,
      description: '',
    },
    mapInput: (v) => ({
      name: v.name,
      ...(v.prefixId ? { prefixId: Number(v.prefixId) } : {}),
      ...(v.cidr ? { cidr: v.cidr } : {}),
      allocPrefixLen: Number(v.allocPrefixLen),
      isDefault: v.isDefault,
      description: v.description || null,
    }),
    actionOptions: {
      successMessage: t('created'),
      refreshOnSuccess: true,
      onSuccess: () => form.reset(),
    },
  });

  return (
    <form
      className="grid gap-4 md:grid-cols-3"
      onSubmit={submit}
      noValidate
      data-testid="vpn-pool-form"
    >
      <FormField control={form.control} name="name" label={t('name')} required>
        {({ field, inputProps }) => <Input {...field} {...inputProps} maxLength={100} />}
      </FormField>
      <FormField control={form.control} name="prefixId" label={t('prefixId')} optional>
        {({ field, inputProps }) => <Input {...field} {...inputProps} inputMode="numeric" />}
      </FormField>
      <FormField control={form.control} name="cidr" label={t('cidr')} optional>
        {({ field, inputProps }) => (
          <CidrInput
            {...inputProps}
            value={field.value}
            onChange={field.onChange}
            onBlur={field.onBlur}
            placeholder="10.255.0.0/24"
          />
        )}
      </FormField>
      <FormField
        control={form.control}
        name="allocPrefixLen"
        label={t('allocPrefixLen')}
        description={t('allocHint')}
        required
      >
        {({ field, inputProps }) => <Input {...field} {...inputProps} inputMode="numeric" />}
      </FormField>
      <FormField control={form.control} name="description" label={t('description_')} optional>
        {({ field, inputProps }) => <Input {...field} {...inputProps} maxLength={500} />}
      </FormField>
      <FormField
        control={form.control}
        name="isDefault"
        label={t('isDefault')}
        orientation="horizontal"
      >
        {({ field, inputProps }) => (
          <Switch id={inputProps.id} checked={field.value} onCheckedChange={field.onChange} />
        )}
      </FormField>
      <FormRootError message={rootError} className="md:col-span-3" />
      <FormActions pending={pending} submitLabel={tc('create')} className="md:col-span-3" />
    </form>
  );
}
