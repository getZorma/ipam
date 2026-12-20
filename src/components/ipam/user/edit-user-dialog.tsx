'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { FormField, useActionForm } from '@/components/common/form';
import { type ActionFn, FormDialog } from '@/components/ipam/site/dialog-shell';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { LOCALES, updateUserInputSchema } from '@/server/contracts/users';
import type { UserStaffDto } from '@/server/contracts/users';

const schema = updateUserInputSchema.pick({
  displayName: true,
  username: true,
  locale: true,
  entraLinkPending: true,
});

const defaults = (user: UserStaffDto) => ({
  displayName: user.displayName,
  username: user.username ?? '',
  locale: user.locale,
  entraLinkPending: user.entraLinkPending,
});

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** Profil eines Kontos bearbeiten; `action` ist `updateUserAction` (erhält `{ id, data }`). */
export function EditUserDialog({
  user,
  action,
  trigger,
}: {
  user: UserStaffDto;
  action: ActionFn;
  trigger: ReactNode;
}) {
  const t = useTranslations('users');
  const [open, setOpen] = useState(false);
  const { form, submit, pending, rootError, clearRootError } = useActionForm({
    schema,
    action,
    defaultValues: defaults(user),
    mapInput: (data) => ({ id: user.id, data }),
    actionOptions: {
      successMessage: t('toasts.updated'),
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
          form.reset(defaults(user));
          clearRootError();
        }
        setOpen(next);
      }}
      title={t('dialog.editTitle')}
      submitLabel={t('actions.edit')}
      pending={pending}
      rootError={rootError}
      onSubmit={submit}
    >
      <FormField control={form.control} name="displayName" label={t('fields.displayName')} required>
        {({ field, inputProps }) => (
          <Input {...field} {...inputProps} value={text(field.value)} maxLength={200} />
        )}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          control={form.control}
          name="username"
          label={t('fields.username')}
          description={t('fields.usernameHint')}
          optional
        >
          {({ field, inputProps }) => (
            <Input {...field} {...inputProps} value={text(field.value)} autoComplete="off" />
          )}
        </FormField>
        <FormField control={form.control} name="locale" label={t('fields.locale')}>
          {({ field, inputProps }) => (
            <NativeSelect {...field} {...inputProps} value={text(field.value)} className="w-full">
              {LOCALES.map((locale) => (
                <NativeSelectOption key={locale} value={locale}>
                  {t(`locales.${locale}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
      </div>
      <FormField
        control={form.control}
        name="entraLinkPending"
        orientation="horizontal"
        label={t('fields.entraLinkPending')}
        description={t('fields.entraLinkPendingHint')}
      >
        {({ field, inputProps }) => (
          <Switch
            id={inputProps.id}
            checked={field.value === true}
            onCheckedChange={field.onChange}
            onBlur={field.onBlur}
            ref={field.ref}
          />
        )}
      </FormField>
    </FormDialog>
  );
}
