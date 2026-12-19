'use client';

import { Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { SiteDto } from '@/server/contracts/sites';
import { type ActionFn, ConfirmActionDialog, useActionRunner } from './form-kit';
import { SiteFormDialog } from './site-form-dialog';

export interface SiteActions {
  update: ActionFn;
  remove: ActionFn;
  restore: ActionFn;
}

/** Bearbeiten, Löschen und Wiederherstellen eines Standorts; nur mit Schreibrecht rendern. */
export function SiteRowActions({
  site,
  actions,
  redirectAfterDelete,
}: {
  site: SiteDto;
  actions: SiteActions;
  /** Nach dem Löschen auf diese Seite wechseln (Detailseite → Liste). */
  redirectAfterDelete?: string;
}) {
  const t = useTranslations('sites');
  const [confirm, setConfirm] = useState<'delete' | 'restore' | null>(null);
  const runner = useActionRunner();
  const router = useRouter();

  async function onConfirm() {
    const deleting = confirm === 'delete';
    const result = await runner.run(
      deleting ? actions.remove : actions.restore,
      { id: site.id },
      deleting ? t('toasts.deleted') : t('toasts.restored'),
    );
    if (result.ok) {
      setConfirm(null);
      if (deleting && redirectAfterDelete) router.push(redirectAfterDelete);
    }
  }

  return (
    <div className="flex items-center gap-1">
      {site.deletedAt ? (
        <Button variant="outline" size="sm" onClick={() => setConfirm('restore')}>
          <RotateCcw aria-hidden />
          {t('actions.restore')}
        </Button>
      ) : (
        <>
          <SiteFormDialog
            site={site}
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
            ? t('dialog.deleteDescription', { name: site.name })
            : t('dialog.restoreDescription', { name: site.name })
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
            key === 'prefixes' || key === 'vlans' || key === 'tunnels'
              ? t(`blocked.${key}`, { count })
              : null,
        }}
      />
    </div>
  );
}
