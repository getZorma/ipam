'use client';

import { Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { SiteDto } from '@/server/contracts/sites';
import { type ActionFn, ActionConfirmDialog } from './dialog-shell';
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
  const router = useRouter();
  const [confirm, setConfirm] = useState<'delete' | 'restore' | null>(null);
  const deleting = confirm === 'delete';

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
            ? t('dialog.deleteDescription', { name: site.name })
            : t('dialog.restoreDescription', { name: site.name })
        }
        confirmLabel={deleting ? t('actions.delete') : t('actions.restore')}
        destructive={deleting}
        action={deleting ? actions.remove : actions.restore}
        input={{ id: site.id }}
        successMessage={deleting ? t('toasts.deleted') : t('toasts.restored')}
        onDone={() => {
          if (deleting && redirectAfterDelete) router.push(redirectAfterDelete);
        }}
        blocked={{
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
