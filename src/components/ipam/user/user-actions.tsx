'use client';

import { KeyRound, Mail, Pencil, Power, PowerOff, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { type ActionFn, ActionConfirmDialog } from '@/components/ipam/site/dialog-shell';
import { Button } from '@/components/ui/button';
import type { UserStaffDto } from '@/server/contracts/users';
import { EditUserDialog } from './edit-user-dialog';
import { InviteLinkDialog } from './invite-link-dialog';

export interface UserActionFns {
  update: ActionFn;
  remove: ActionFn;
  resendInvite: ActionFn;
  resetTotp: ActionFn;
}

type Confirm = 'disable' | 'enable' | 'delete' | 'resend' | 'resetTotp';

/** Bearbeiten, (De-)Aktivieren, Löschen und Einladung erneut senden. */
export function UserActions({ user, actions }: { user: UserStaffDto; actions: UserActionFns }) {
  const t = useTranslations('users');
  const router = useRouter();
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [link, setLink] = useState<string | null>(null);

  const config: Record<
    Confirm,
    { action: ActionFn; input: unknown; success: string; destructive?: boolean }
  > = {
    disable: {
      action: actions.update,
      input: { id: user.id, data: { status: 'disabled' } },
      success: t('toasts.disabled'),
      destructive: true,
    },
    enable: {
      action: actions.update,
      input: { id: user.id, data: { status: 'active' } },
      success: t('toasts.enabled'),
    },
    delete: {
      action: actions.remove,
      input: { id: user.id },
      success: t('toasts.deleted'),
      destructive: true,
    },
    resetTotp: {
      action: actions.resetTotp,
      input: { id: user.id },
      success: t('toasts.totpReset'),
    },
    resend: { action: actions.resendInvite, input: { id: user.id }, success: t('toasts.invited') },
  };
  const current = confirm ? config[confirm] : null;

  return (
    <div className="flex flex-wrap items-center gap-1">
      <EditUserDialog
        user={user}
        action={actions.update}
        trigger={
          <Button variant="outline" size="sm">
            <Pencil aria-hidden />
            {t('actions.edit')}
          </Button>
        }
      />
      {user.status === 'invited' ? (
        <Button variant="outline" size="sm" onClick={() => setConfirm('resend')}>
          <Mail aria-hidden />
          {t('actions.resendInvite')}
        </Button>
      ) : null}
      {user.status === 'disabled' ? (
        <Button variant="outline" size="sm" onClick={() => setConfirm('enable')}>
          <Power aria-hidden />
          {t('actions.enable')}
        </Button>
      ) : (
        <Button variant="outline" size="sm" onClick={() => setConfirm('disable')}>
          <PowerOff aria-hidden />
          {t('actions.disable')}
        </Button>
      )}
      {user.hasTotp ? (
        <Button variant="outline" size="sm" onClick={() => setConfirm('resetTotp')}>
          <KeyRound aria-hidden />
          {t('actions.resetTotp')}
        </Button>
      ) : null}
      <Button variant="outline" size="sm" onClick={() => setConfirm('delete')}>
        <Trash2 aria-hidden />
        {t('actions.delete')}
      </Button>

      {current ? (
        <ActionConfirmDialog
          open
          onOpenChange={(open) => !open && setConfirm(null)}
          title={t(
            `dialog.${confirm === 'resend' ? 'resend' : confirm}Title` as 'dialog.deleteTitle',
          )}
          description={t(
            `dialog.${confirm === 'resend' ? 'resend' : confirm}Description` as 'dialog.deleteDescription',
            { name: user.displayName },
          )}
          confirmLabel={t(
            confirm === 'resend'
              ? 'actions.resendInvite'
              : (`actions.${confirm}` as 'actions.delete'),
          )}
          destructive={current.destructive}
          action={current.action}
          input={current.input}
          successMessage={current.success}
          onDone={(data) => {
            if (confirm === 'delete') router.push('/admin/users');
            if (confirm === 'resend') {
              setLink((data as { inviteLink: string | null }).inviteLink);
            }
          }}
        />
      ) : null}
      <InviteLinkDialog link={link} userName={user.displayName} onClose={() => setLink(null)} />
    </div>
  );
}
