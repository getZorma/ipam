'use client';

import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { FormField, useActionForm } from '@/components/common/form';
import { type ActionFn, FormDialog } from '@/components/ipam/site/dialog-shell';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { LOCALES, createUserInputSchema } from '@/server/contracts/users';
import type { CreateUserResult, UserStaffDto } from '@/server/contracts/users';
import { InviteLinkDialog } from './invite-link-dialog';
import { type CustomerOption, RolesEditor, type SiteOption } from './roles-editor';

const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

const defaults = (type: 'staff' | 'customer', customerId: number | null) => ({
  type,
  customerId,
  email: '',
  displayName: '',
  username: '',
  locale: 'de' as const,
  roles: [],
  sendInvite: true,
  entraLinkPending: false,
});

/**
 * Benutzer anlegen (Betreiber). `canCreateStaff` bestimmt, ob Betreiberkonten angeboten werden
 * (Recht `user.manage`); sonst nur Kundenbenutzer (Netzadmin).
 */
export function CreateUserDialog({
  action,
  trigger,
  canCreateStaff,
  customers,
  sites,
  defaultCustomerId,
}: {
  action: ActionFn;
  trigger: ReactNode;
  canCreateStaff: boolean;
  customers: readonly CustomerOption[];
  sites: readonly SiteOption[];
  defaultCustomerId?: number;
}) {
  const t = useTranslations('users');
  const [open, setOpen] = useState(false);
  const [invite, setInvite] = useState<{ link: string; name: string } | null>(null);
  const initialType = canCreateStaff ? 'staff' : 'customer';
  const initialCustomer = defaultCustomerId ?? null;

  const { form, submit, pending, rootError, clearRootError } = useActionForm({
    schema: createUserInputSchema,
    action,
    defaultValues: defaults(initialType, initialCustomer),
    actionOptions: {
      successMessage: t('toasts.created'),
      refreshOnSuccess: true,
      onSuccess: (data) => {
        const result = data as CreateUserResult<UserStaffDto>;
        setOpen(false);
        if (result.inviteLink)
          setInvite({ link: result.inviteLink, name: result.user.displayName });
        else toast.info(t('invite.mailed'));
      },
    },
  });
  const type = form.watch('type');

  return (
    <>
      <FormDialog
        trigger={trigger}
        open={open}
        onOpenChange={(next) => {
          if (next) {
            form.reset(defaults(initialType, initialCustomer));
            clearRootError();
          }
          setOpen(next);
        }}
        title={t('dialog.createTitle')}
        description={t('dialog.createDescription')}
        submitLabel={t('actions.create')}
        pending={pending}
        rootError={rootError}
        onSubmit={submit}
      >
        {canCreateStaff ? (
          <FormField control={form.control} name="type" label={t('fields.type')} required>
            {({ field, inputProps }) => (
              <NativeSelect
                {...field}
                {...inputProps}
                className="w-full"
                onChange={(event) => {
                  field.onChange(event);
                  form.setValue('roles', []);
                  if (event.target.value === 'staff') form.setValue('customerId', null);
                }}
              >
                <NativeSelectOption value="staff">{t('types.staff')}</NativeSelectOption>
                <NativeSelectOption value="customer">{t('types.customer')}</NativeSelectOption>
              </NativeSelect>
            )}
          </FormField>
        ) : null}
        {type === 'customer' ? (
          <FormField
            control={form.control}
            name="customerId"
            label={t('fields.customer')}
            description={t('fields.customerHint')}
            required
          >
            {({ field, inputProps }) => (
              <NativeSelect
                {...field}
                {...inputProps}
                value={text(field.value)}
                className="w-full"
                onChange={(event) =>
                  field.onChange(event.target.value === '' ? null : event.target.value)
                }
              >
                <NativeSelectOption value="">{t('rolesEditor.pickCustomer')}</NativeSelectOption>
                {customers.map((c) => (
                  <NativeSelectOption key={c.id} value={String(c.id)}>
                    {c.customerNo} – {c.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="displayName"
            label={t('fields.displayName')}
            required
          >
            {({ field, inputProps }) => (
              <Input {...field} {...inputProps} value={text(field.value)} maxLength={200} />
            )}
          </FormField>
          <FormField control={form.control} name="email" label={t('fields.email')} required>
            {({ field, inputProps }) => (
              <Input
                {...field}
                {...inputProps}
                type="email"
                autoComplete="off"
                value={text(field.value)}
              />
            )}
          </FormField>
        </div>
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
              <NativeSelect {...field} {...inputProps} className="w-full">
                {LOCALES.map((locale) => (
                  <NativeSelectOption key={locale} value={locale}>
                    {t(`locales.${locale}`)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
        </div>
        <FormField control={form.control} name="roles" label={t('fields.roles')}>
          {({ field }) => (
            <RolesEditor
              idPrefix="create-roles"
              userType={type}
              value={field.value ?? []}
              onChange={field.onChange}
              sites={sites}
              customers={customers}
            />
          )}
        </FormField>
        <FormField
          control={form.control}
          name="sendInvite"
          orientation="horizontal"
          label={t('fields.sendInvite')}
          description={t('fields.sendInviteHint')}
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
        {type === 'staff' ? (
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
        ) : null}
      </FormDialog>
      <InviteLinkDialog
        link={invite?.link ?? null}
        userName={invite?.name ?? ''}
        onClose={() => setInvite(null)}
      />
    </>
  );
}
