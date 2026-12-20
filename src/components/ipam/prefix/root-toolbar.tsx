'use client';

import { FolderPlus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { CreateContainerDialog } from './create-container-dialog';
import type { PrefixActions, PrefixCapabilities, SiteRef } from './types';

/** „Container anlegen“ (oberste Ebene) und „Netz anlegen“ (→ `/networks/new`, AP-12). */
export function RootToolbar({
  capabilities,
  sites,
  createContainer,
  primaryOnly = false,
}: {
  capabilities: PrefixCapabilities;
  sites: SiteRef[];
  createContainer: PrefixActions['createContainer'];
  /** Nur den Container-Knopf zeigen (für den Leerzustand). */
  primaryOnly?: boolean;
}) {
  const t = useTranslations('prefixes.actions');
  const [open, setOpen] = useState(false);
  if (!capabilities.canWrite) return null;
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <FolderPlus data-icon="inline-start" aria-hidden />
        {t('createContainer')}
      </Button>
      {!primaryOnly && capabilities.canCreateNetwork ? (
        <Button asChild variant="outline" size="sm">
          <Link href="/networks/new">{t('createNetwork')}</Link>
        </Button>
      ) : null}
      <CreateContainerDialog
        open={open}
        onOpenChange={setOpen}
        sites={sites}
        action={createContainer}
      />
    </>
  );
}
