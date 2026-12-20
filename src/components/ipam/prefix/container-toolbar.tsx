'use client';

import { FolderPlus, Scissors, Search, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { useServerAction } from '@/components/common/use-server-action';
import { Button } from '@/components/ui/button';
import type { PrefixStaffDto } from '@/server/contracts/prefixes';
import { CreateContainerDialog } from './create-container-dialog';
import { NextFreeDialog } from './next-free-dialog';
import { SplitDialog } from './split-dialog';
import type { PrefixActions, PrefixCapabilities, SiteRef } from './types';

/**
 * Aktionsleiste der Container-Seite. Jede Aktion erscheint nur mit dem passenden Recht
 * (`prefix.write`, `prefix.allocate`, `prefix.next_free`); der Service prüft zusätzlich.
 */
export function ContainerToolbar({
  prefix,
  capabilities,
  sites,
  actions,
}: {
  prefix: PrefixStaffDto;
  capabilities: PrefixCapabilities;
  sites: SiteRef[];
  actions: PrefixActions;
}) {
  const t = useTranslations('prefixes');
  const router = useRouter();
  const [dialog, setDialog] = useState<'create' | 'nextFree' | 'split' | 'delete' | null>(null);
  const close = (open: boolean) => {
    if (!open) setDialog(null);
  };

  const remove = useServerAction(actions.remove, {
    successMessage: t('delete.success', { cidr: prefix.cidr }),
    onSuccess: (data) => {
      if (!('mock' in data)) router.push('/prefixes');
    },
  });

  const isContainer = prefix.kind === 'container';
  const showNextFree = isContainer && (capabilities.canNextFree || capabilities.canAllocate);

  return (
    <>
      {capabilities.canWrite && isContainer ? (
        <Button variant="outline" size="sm" onClick={() => setDialog('create')}>
          <FolderPlus data-icon="inline-start" aria-hidden />
          {t('actions.createContainer')}
        </Button>
      ) : null}
      {capabilities.canCreateNetwork && isContainer ? (
        <Button asChild variant="outline" size="sm">
          <Link href={`/networks/new?parent=${prefix.id}`}>{t('actions.createNetwork')}</Link>
        </Button>
      ) : null}
      {showNextFree ? (
        <Button size="sm" onClick={() => setDialog('nextFree')}>
          <Search data-icon="inline-start" aria-hidden />
          {t('actions.nextFree')}
        </Button>
      ) : null}
      {capabilities.canWrite ? (
        <Button variant="outline" size="sm" onClick={() => setDialog('split')}>
          <Scissors data-icon="inline-start" aria-hidden />
          {t('actions.split')}
        </Button>
      ) : null}
      {capabilities.canWrite ? (
        <Button variant="ghost" size="sm" onClick={() => setDialog('delete')}>
          <Trash2 data-icon="inline-start" aria-hidden />
          {t('actions.delete')}
        </Button>
      ) : null}

      {capabilities.canWrite ? (
        <CreateContainerDialog
          open={dialog === 'create'}
          onOpenChange={close}
          sites={sites}
          action={actions.createContainer}
        />
      ) : null}
      {showNextFree ? (
        <NextFreeDialog
          open={dialog === 'nextFree'}
          onOpenChange={close}
          container={prefix}
          sites={sites}
          actions={actions}
          canAllocate={capabilities.canAllocate}
        />
      ) : null}
      {capabilities.canWrite ? (
        <SplitDialog
          open={dialog === 'split'}
          onOpenChange={close}
          prefix={prefix}
          split={actions.split}
        />
      ) : null}
      {capabilities.canWrite ? (
        <ConfirmDialog
          open={dialog === 'delete'}
          onOpenChange={close}
          destructive
          title={t('delete.title', { cidr: prefix.cidr })}
          description={t(isContainer ? 'delete.descriptionContainer' : 'delete.descriptionNetwork')}
          confirmLabel={t('delete.confirmLabel')}
          onConfirm={async () => {
            const result = await remove.run({ id: prefix.id, version: prefix.version });
            if (!result.ok) throw new Error(result.error.code);
          }}
        />
      ) : null}
    </>
  );
}
