'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormActions, FormRootError } from '@/components/common/form';
import { useServerAction } from '@/components/common/use-server-action';
import type { ActionFn } from '@/components/ipam/site/dialog-shell';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { setUserRolesInputSchema } from '@/server/contracts/users';
import type { UserStaffDto } from '@/server/contracts/users';
import { RoleBadges } from './role-badges';
import { type CustomerOption, type RoleRow, RolesEditor, type SiteOption } from './roles-editor';

const manualRows = (user: UserStaffDto): RoleRow[] =>
  user.roles.filter((r) => r.source === 'manual').map(({ role, scope }) => ({ role, scope }));

/**
 * Rollen eines Kontos bearbeiten. Manuell vergebene Rollen sind editierbar; aus Entra
 * synchronisierte Rollen erscheinen schreibgeschützt (`managed_by_entra`).
 * `action` ist `setUserRolesAction` (erhält `{ id, roles }`).
 */
export function UserRolesCard({
  user,
  action,
  sites,
  customers,
}: {
  user: UserStaffDto;
  action: ActionFn;
  sites: readonly SiteOption[];
  customers: readonly CustomerOption[];
}) {
  const t = useTranslations('users');
  const [rows, setRows] = useState<RoleRow[]>(() => manualRows(user));
  const [invalid, setInvalid] = useState<string | null>(null);
  const runner = useServerAction<never, unknown>(action, {
    successMessage: t('toasts.rolesUpdated'),
    refreshOnSuccess: true,
    silentErrors: true,
  });
  const entraRoles = user.roles.filter((r) => r.source !== 'manual');

  async function save() {
    const parsed = setUserRolesInputSchema.safeParse({ roles: rows });
    if (!parsed.success) {
      setInvalid(t('rolesEditor.incomplete'));
      return;
    }
    setInvalid(null);
    await runner.run({ id: user.id, ...parsed.data } as never);
  }

  return (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <h3 className="text-sm font-medium">{t('rolesEditor.manual')}</h3>
        <RolesEditor
          idPrefix="user-roles"
          userType={user.type}
          value={rows}
          onChange={(next) => {
            setRows(next);
            setInvalid(null);
          }}
          sites={sites}
          customers={customers}
        />
        {user.type === 'staff' ? (
          <p className="text-xs text-muted-foreground">{t('rolesEditor.superadminNote')}</p>
        ) : null}
      </div>
      {entraRoles.length > 0 ? (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium">{t('rolesEditor.entra')}</h3>
          <RoleBadges roles={entraRoles} />
          <p className="text-xs text-muted-foreground">{t('rolesEditor.entraNote')}</p>
        </div>
      ) : null}
      {invalid ? (
        <Alert variant="destructive">
          <AlertDescription>{invalid}</AlertDescription>
        </Alert>
      ) : null}
      <FormRootError problem={runner.error} />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <FormActions pending={runner.pending} submitLabel={t('actions.saveRoles')} />
      </form>
    </div>
  );
}
