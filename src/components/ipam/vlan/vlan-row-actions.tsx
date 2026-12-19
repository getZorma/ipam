'use client';

import { Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  type ActionFn,
  ConfirmActionDialog,
  useActionRunner,
} from '@/components/ipam/site/form-kit';
import { Button } from '@/components/ui/button';
import type { SiteRef, VlanDto } from '@/server/contracts/sites';
import { VlanFormDialog } from './vlan-form-dialog';

export interface VlanActions {
  update: ActionFn;
  remove: ActionFn;
  restore: ActionFn;
}

export function VlanRowActions({
  vlan,
  sites,
  actions,
}: {
  vlan: VlanDto;
  sites: readonly SiteRef[];
  actions: VlanActions;
}) {
  const t = useTranslations('vlans');
  const [confirm, setConfirm] = useState<'delete' | 'restore' | null>(null);
  const runner = useActionRunner();

  async function onConfirm() {
    const deleting = confirm === 'delete';
    const result = await runner.run(
      deleting ? actions.remove : actions.restore,
      { id: vlan.id },
      deleting ? t('toasts.deleted') : t('toasts.restored'),
    );
    if (result.ok) setConfirm(null);
  }

  return (
    <div className="flex items-center justify-end gap-1">
      {vlan.deletedAt ? (
        <Button variant="outline" size="sm" onClick={() => setConfirm('restore')}>
          <RotateCcw aria-hidden />
          {t('actions.restore')}
        </Button>
      ) : (
        <>
          <VlanFormDialog
            vlan={vlan}
            sites={sites}
            action={actions.update}
            trigger={
              <Button variant="outline" size="sm">
                <Pencil aria-hidden />
                {t('actions.edit')}
              </Button>
            }
          />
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
            ? t('dialog.deleteDescription', { vid: vlan.vid, name: vlan.name })
            : t('dialog.restoreDescription', { vid: vlan.vid, name: vlan.name })
        }
        confirmLabel={confirm === 'delete' ? t('actions.delete') : t('actions.restore')}
        destructive={confirm === 'delete'}
        pending={runner.pending}
        problem={runner.problem}
        onConfirm={onConfirm}
        blockers={{
          intro: t('blocked.intro'),
          outro: t('blocked.outro'),
          format: (key, count) => (key === 'networks' ? t('blocked.networks', { count }) : null),
        }}
      />
    </div>
  );
}
