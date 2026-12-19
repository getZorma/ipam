'use client';

import { Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { type ActionFn, ActionConfirmDialog } from '@/components/ipam/site/dialog-shell';
import { Button } from '@/components/ui/button';
import type { CustomerStaffDto } from '@/server/contracts/customers';
import { CustomerFormDialog } from './customer-form-dialog';

export interface CustomerActions {
  update: ActionFn;
  remove: ActionFn;
  restore: ActionFn;
}

/** Bearbeiten (`customer.write`), Löschen und Wiederherstellen (`customer.delete`). */
export function CustomerRowActions({
  customer,
  actions,
  can,
  redirectAfterDelete,
}: {
  customer: CustomerStaffDto;
  actions: CustomerActions;
  can: { write: boolean; delete: boolean };
  redirectAfterDelete?: string;
}) {
  const t = useTranslations('customers');
  const router = useRouter();
  const [confirm, setConfirm] = useState<'delete' | 'restore' | null>(null);
  const deleting = confirm === 'delete';

  return (
    <div className="flex items-center gap-1">
      {customer.deletedAt ? (
        can.delete ? (
          <Button variant="outline" size="sm" onClick={() => setConfirm('restore')}>
            <RotateCcw aria-hidden />
            {t('actions.restore')}
          </Button>
        ) : null
      ) : (
        <>
          {can.write ? (
            <CustomerFormDialog
              customer={customer}
              action={actions.update}
              trigger={
                <Button variant="outline" size="sm">
                  <Pencil aria-hidden />
                  {t('actions.edit')}
                </Button>
              }
            />
          ) : null}
          {can.delete ? (
            <Button variant="outline" size="sm" onClick={() => setConfirm('delete')}>
              <Trash2 aria-hidden />
              {t('actions.delete')}
            </Button>
          ) : null}
        </>
      )}
      <ActionConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={deleting ? t('dialog.deleteTitle') : t('dialog.restoreTitle')}
        description={
          deleting
            ? t('dialog.deleteDescription', { name: customer.name })
            : t('dialog.restoreDescription', { name: customer.name })
        }
        confirmLabel={deleting ? t('actions.delete') : t('actions.restore')}
        destructive={deleting}
        action={deleting ? actions.remove : actions.restore}
        input={{ id: customer.id }}
        successMessage={deleting ? t('toasts.deleted') : t('toasts.restored')}
        onDone={() => {
          if (deleting && redirectAfterDelete) router.push(redirectAfterDelete);
        }}
        blocked={{
          intro: t('blocked.intro'),
          outro: t('blocked.outro'),
          format: (key, count) =>
            key === 'prefixes' || key === 'addresses' ? t(`blocked.${key}`, { count }) : null,
        }}
      />
    </div>
  );
}
