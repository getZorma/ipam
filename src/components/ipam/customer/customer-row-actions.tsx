'use client';

import { Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  type ActionFn,
  ConfirmActionDialog,
  useActionRunner,
} from '@/components/ipam/site/form-kit';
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
  const [confirm, setConfirm] = useState<'delete' | 'restore' | null>(null);
  const runner = useActionRunner();
  const router = useRouter();

  async function onConfirm() {
    const deleting = confirm === 'delete';
    const result = await runner.run(
      deleting ? actions.remove : actions.restore,
      { id: customer.id },
      deleting ? t('toasts.deleted') : t('toasts.restored'),
    );
    if (result.ok) {
      setConfirm(null);
      if (deleting && redirectAfterDelete) router.push(redirectAfterDelete);
    }
  }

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
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                runner.reset();
                setConfirm('delete');
              }}
            >
              <Trash2 aria-hidden />
              {t('actions.delete')}
            </Button>
          ) : null}
        </>
      )}
      <ConfirmActionDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) {
            setConfirm(null);
            runner.reset();
          }
        }}
        title={confirm === 'delete' ? t('dialog.deleteTitle') : t('dialog.restoreTitle')}
        description={
          confirm === 'delete'
            ? t('dialog.deleteDescription', { name: customer.name })
            : t('dialog.restoreDescription', { name: customer.name })
        }
        confirmLabel={confirm === 'delete' ? t('actions.delete') : t('actions.restore')}
        destructive={confirm === 'delete'}
        pending={runner.pending}
        problem={runner.problem}
        onConfirm={onConfirm}
        blockers={{
          intro: t('blocked.intro'),
          outro: t('blocked.outro'),
          format: (key, count) =>
            key === 'prefixes' || key === 'addresses' ? t(`blocked.${key}`, { count }) : null,
        }}
      />
    </div>
  );
}
