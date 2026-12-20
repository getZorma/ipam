'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { toast } from 'sonner';

/**
 * Hinweis nach dem Anlegen eines Prefix/Netzes, das sich mit einem per VPN verbundenen Standort
 * überschneidet. Nicht blockierend: Das Netz ist angelegt, die Überschneidung steht auf der
 * VPN-Konfliktseite (`/vpn/conflicts`). Ohne Konflikte passiert nichts.
 */
export function useVpnConflictHint(): (count: number | undefined) => void {
  const t = useTranslations('vpn.createHint');
  const router = useRouter();
  return useCallback(
    (count) => {
      if (!count) return;
      toast.warning(t('title', { count }), {
        description: t('description'),
        duration: 20_000,
        action: { label: t('show'), onClick: () => router.push('/vpn/conflicts') },
      });
    },
    [t, router],
  );
}
