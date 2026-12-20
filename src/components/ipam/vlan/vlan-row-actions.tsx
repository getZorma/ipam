'use client';

import { Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { type ActionFn, ActionConfirmDialog } from '@/components/ipam/site/dialog-shell';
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
  const deleting = confirm === 'delete';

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
          <Button variant="outline" size="sm" onClick={() => setConfirm('delete')}>
            <Trash2 aria-hidden />
            {t('actions.delete')}
          </Button>
        </>
      )}
      <ActionConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={deleting ? t('dialog.deleteTitle') : t('dialog.restoreTitle')}
        description={
          deleting
            ? t('dialog.deleteDescription', { vid: vlan.vid, name: vlan.name })
            : t('dialog.restoreDescription', { vid: vlan.vid, name: vlan.name })
        }
        confirmLabel={deleting ? t('actions.delete') : t('actions.restore')}
        destructive={deleting}
        action={deleting ? actions.remove : actions.restore}
        input={{ id: vlan.id }}
        successMessage={deleting ? t('toasts.deleted') : t('toasts.restored')}
        blocked={{
          intro: t('blocked.intro'),
          outro: t('blocked.outro'),
          format: (key, count) => (key === 'networks' ? t('blocked.networks', { count }) : null),
        }}
      />
    </div>
  );
}
