'use client';

import { Plus, Power, PowerOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useFormatter } from 'next-intl';
import { type ReactNode, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import {
  DataTable,
  type DataTableColumn,
  createDataTableColumns,
} from '@/components/common/data-table';
import { FormField, useActionForm } from '@/components/common/form';
import { EmptyState } from '@/components/common/states';
import { useServerAction } from '@/components/common/use-server-action';
import {
  type ActionFn,
  ActionConfirmDialog,
  FormDialog,
} from '@/components/ipam/site/dialog-shell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { CUSTOMER_ASSIGNABLE_ROLES } from '@/server/authz/roles';
import { emailSchema } from '@/server/contracts/common';
import { LOCALES, type CreateUserResult, type UserCustomerDto } from '@/server/contracts/users';
import { InviteLinkDialog } from './invite-link-dialog';

const col = createDataTableColumns<UserCustomerDto>();
type CustomerRole = (typeof CUSTOMER_ASSIGNABLE_ROLES)[number];

export interface PortalUserActions {
  create: ActionFn;
  setRole: ActionFn;
  setStatus: ActionFn;
}

/** Rolle des Benutzers beim angezeigten Kunden. */
const roleOf = (user: UserCustomerDto): CustomerRole | '' =>
  (user.roles.find((r) => (CUSTOMER_ASSIGNABLE_ROLES as readonly string[]).includes(r.role))
    ?.role as CustomerRole | undefined) ?? '';

/** Rollenwahl in der Tabelle: ändert die Rolle sofort (mit Rückmeldung), Fehler erscheinen als Hinweis. */
function RoleSelect({
  user,
  customerId,
  action,
  disabled,
}: {
  user: UserCustomerDto;
  customerId: number;
  action: ActionFn;
  disabled: boolean;
}) {
  const t = useTranslations('users');
  const runner = useServerAction<never, unknown>(action, {
    successMessage: t('toasts.roleChanged'),
    refreshOnSuccess: true,
  });
  return (
    <NativeSelect
      aria-label={`${t('portal.role')}: ${user.displayName}`}
      size="sm"
      value={roleOf(user)}
      disabled={disabled || runner.pending}
      onChange={(event) =>
        void runner.run({ userId: user.id, customerId, role: event.target.value } as never)
      }
    >
      {roleOf(user) === '' ? <NativeSelectOption value="" /> : null}
      {CUSTOMER_ASSIGNABLE_ROLES.map((role) => (
        <NativeSelectOption key={role} value={role}>
          {t(`roles.${role}`)}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

function StatusButton({ user, action }: { user: UserCustomerDto; action: ActionFn }) {
  const t = useTranslations('users');
  const [open, setOpen] = useState(false);
  const disabling = user.status !== 'disabled';
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        {disabling ? <PowerOff aria-hidden /> : <Power aria-hidden />}
        {disabling ? t('actions.disable') : t('actions.enable')}
      </Button>
      <ActionConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={disabling ? t('dialog.disableTitle') : t('dialog.enableTitle')}
        description={
          disabling
            ? t('dialog.disableDescription', { name: user.displayName })
            : t('dialog.enableDescription', { name: user.displayName })
        }
        confirmLabel={disabling ? t('actions.disable') : t('actions.enable')}
        destructive={disabling}
        action={action}
        input={{ userId: user.id, status: disabling ? 'disabled' : 'active' }}
        successMessage={disabling ? t('toasts.disabled') : t('toasts.enabled')}
      />
    </>
  );
}

/** Benutzerliste des Kundenportals (Kunden-DTO, ohne Betreiberfelder). */
export function PortalUsersTable({
  users,
  customerId,
  actions,
  currentUserId,
}: {
  users: readonly UserCustomerDto[];
  customerId: number;
  actions: PortalUserActions;
  /** Das eigene Konto: Rolle und Status lassen sich hier nicht versehentlich ändern. */
  currentUserId: number;
}) {
  const t = useTranslations('users');
  const format = useFormatter();
  const columns = useMemo<DataTableColumn<UserCustomerDto>[]>(
    () =>
      col.columns([
        col.accessor('displayName', {
          header: t('columns.name'),
          cell: (c) => (
            <div className="flex flex-col">
              <span className="font-medium">
                {c.getValue()}
                {c.row.original.id === currentUserId ? (
                  <Badge variant="secondary" className="ml-2">
                    {t('portal.you')}
                  </Badge>
                ) : null}
              </span>
              <span className="text-xs text-muted-foreground">{c.row.original.email}</span>
            </div>
          ),
        }),
        col.display({
          id: 'role',
          header: t('portal.role'),
          enableSorting: false,
          cell: (c) => (
            <RoleSelect
              user={c.row.original}
              customerId={customerId}
              action={actions.setRole}
              disabled={c.row.original.id === currentUserId}
            />
          ),
        }),
        col.accessor('status', {
          header: t('columns.status'),
          cell: (c) => (
            <Badge variant={c.getValue() === 'active' ? 'outline' : 'secondary'}>
              {t(`status.${c.getValue()}`)}
            </Badge>
          ),
        }),
        col.accessor((user) => user.lastLoginAt ?? '', {
          id: 'lastLogin',
          header: t('columns.lastLogin'),
          cell: (c) =>
            c.getValue()
              ? format.dateTime(new Date(c.getValue()), { dateStyle: 'medium', timeStyle: 'short' })
              : t('never'),
        }),
        col.display({
          id: 'actions',
          header: () => <span className="sr-only">{t('columns.actions')}</span>,
          enableSorting: false,
          meta: { align: 'end' },
          cell: (c) =>
            c.row.original.id === currentUserId ? null : (
              <StatusButton user={c.row.original} action={actions.setStatus} />
            ),
        }),
      ]),
    [t, format, customerId, actions, currentUserId],
  );
  return (
    <DataTable
      data={users}
      columns={columns}
      getRowId={(user) => String(user.id)}
      caption={t('portal.title')}
      emptyState={<EmptyState title={t('portal.empty')} className="border-0" />}
    />
  );
}

const inviteSchema = z.strictObject({
  email: emailSchema,
  displayName: z.string().trim().min(1).max(200),
  role: z.enum(CUSTOMER_ASSIGNABLE_ROLES),
  locale: z.enum(LOCALES),
});

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** Benutzer im Portal einladen: nur Rollen KA/KB/RO beim eigenen Kunden. */
export function PortalCreateUserDialog({
  customerId,
  action,
  trigger,
}: {
  customerId: number;
  action: ActionFn;
  trigger: ReactNode;
}) {
  const t = useTranslations('users');
  const [open, setOpen] = useState(false);
  const [invite, setInvite] = useState<{ link: string; name: string } | null>(null);
  const initial = {
    email: '',
    displayName: '',
    role: 'customer_user' as const,
    locale: 'de' as const,
  };
  const { form, submit, pending, rootError, clearRootError } = useActionForm({
    schema: inviteSchema,
    action,
    defaultValues: initial,
    mapInput: (values) => ({ ...values, customerId }),
    actionOptions: {
      successMessage: t('toasts.created'),
      refreshOnSuccess: true,
      onSuccess: (data) => {
        const result = data as CreateUserResult<UserCustomerDto>;
        setOpen(false);
        if (result.inviteLink)
          setInvite({ link: result.inviteLink, name: result.user.displayName });
        else toast.info(t('invite.mailed'));
      },
    },
  });
  return (
    <>
      <FormDialog
        trigger={trigger}
        open={open}
        onOpenChange={(next) => {
          if (next) {
            form.reset(initial);
            clearRootError();
          }
          setOpen(next);
        }}
        title={t('portal.createTitle')}
        description={t('portal.createDescription')}
        submitLabel={t('portal.create')}
        pending={pending}
        rootError={rootError}
        onSubmit={submit}
      >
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
        <FormField
          control={form.control}
          name="role"
          label={t('portal.role')}
          description={t('portal.roleHint')}
          required
        >
          {({ field, inputProps }) => (
            <NativeSelect {...field} {...inputProps} className="w-full">
              {CUSTOMER_ASSIGNABLE_ROLES.map((role) => (
                <NativeSelectOption key={role} value={role}>
                  {t(`roles.${role}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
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
      </FormDialog>
      <InviteLinkDialog
        link={invite?.link ?? null}
        userName={invite?.name ?? ''}
        onClose={() => setInvite(null)}
      />
    </>
  );
}

/** Beschriftete Schaltfläche „Benutzer einladen“ (für die Seite). */
export function InviteButton({ label }: { label: string }) {
  return (
    <Button>
      <Plus aria-hidden />
      {label}
    </Button>
  );
}
