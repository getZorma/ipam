'use client';

import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { CidrInput } from '@/components/common/ip-input';
import { FormActions, FormField, FormRootError, useActionForm } from '@/components/common/form';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useVpnConflictHint } from '@/components/ipam/vpn/use-vpn-conflict-hint';
import { PREFIX_STATUSES } from '@/server/contracts/enums';
import { cidrStringSchema, idSchema, optionalText } from '@/server/contracts/common';
import type { PrefixWarnings } from '@/server/contracts/vpn';
import type { PrefixActions, SiteRef } from './types';

/** Formularschema: dieselben Feldregeln wie `createContainerInputSchema`; `siteId` kommt als Text. */
const formSchema = z.object({
  cidr: cidrStringSchema,
  name: optionalText(100),
  description: optionalText(500),
  siteId: z.preprocess(
    (value) => (value === '' || value == null ? null : Number(value)),
    idSchema.nullable(),
  ),
  status: z.enum(PREFIX_STATUSES),
  internalNote: optionalText(10_000),
});

export function CreateContainerDialog({
  open,
  onOpenChange,
  sites,
  action,
  onCreated,
  defaultCidr = '',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sites: SiteRef[];
  action: PrefixActions['createContainer'];
  onCreated?: () => void;
  defaultCidr?: string;
}) {
  const t = useTranslations('prefixes.createContainer');
  const tStatus = useTranslations('prefixes.status');
  const vpnConflictHint = useVpnConflictHint();

  const { form, submit, pending, rootError, clearRootError } = useActionForm({
    schema: formSchema,
    action: action as never,
    defaultValues: {
      cidr: defaultCidr,
      name: '',
      description: '',
      siteId: '' as never,
      status: 'active',
      internalNote: '',
    },
    actionOptions: {
      successMessage: false,
      refreshOnSuccess: true,
      onSuccess: (data) => {
        vpnConflictHint(
          (data as { warnings?: PrefixWarnings } | undefined)?.warnings?.vpnConflicts.length,
        );
        onOpenChange(false);
        form.reset();
        onCreated?.();
      },
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          form.reset();
          clearRootError();
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <FormField control={form.control} name="cidr" label={t('cidr')} required>
            {({ field, inputProps }) => <CidrInput {...field} {...inputProps} showError={false} />}
          </FormField>
          <FormField control={form.control} name="name" label={t('name')} optional>
            {({ field, inputProps }) => (
              <Input {...field} {...inputProps} value={(field.value as string) ?? ''} />
            )}
          </FormField>
          <FormField
            control={form.control}
            name="description"
            label={t('descriptionField')}
            optional
          >
            {({ field, inputProps }) => (
              <Input {...field} {...inputProps} value={(field.value as string) ?? ''} />
            )}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="siteId"
              label={t('site')}
              description={t('siteHint')}
            >
              {({ field, inputProps }) => (
                <NativeSelect
                  {...inputProps}
                  className="w-full"
                  name={field.name}
                  value={String(field.value ?? '')}
                  onChange={(event) => field.onChange(event.target.value)}
                  onBlur={field.onBlur}
                >
                  <NativeSelectOption value="">{t('siteNone')}</NativeSelectOption>
                  {sites.map((site) => (
                    <NativeSelectOption key={site.id} value={String(site.id)}>
                      {site.code} – {site.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField control={form.control} name="status" label={t('status')}>
              {({ field, inputProps }) => (
                <NativeSelect
                  {...inputProps}
                  className="w-full"
                  name={field.name}
                  value={field.value as string}
                  onChange={(event) => field.onChange(event.target.value)}
                  onBlur={field.onBlur}
                >
                  {PREFIX_STATUSES.map((status) => (
                    <NativeSelectOption key={status} value={status}>
                      {tStatus(status)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </FormField>
          </div>
          <FormField control={form.control} name="internalNote" label={t('internalNote')} optional>
            {({ field, inputProps }) => (
              <Textarea {...field} {...inputProps} rows={2} value={(field.value as string) ?? ''} />
            )}
          </FormField>
          <FormRootError message={rootError} />
          <FormActions
            pending={pending}
            submitLabel={t('submit')}
            onCancel={() => onOpenChange(false)}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}
