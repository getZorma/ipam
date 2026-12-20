'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { LoadingState } from '@/components/common/states';
import { HistoryList, type HistoryEntry } from '@/components/ipam/history';
import type { AddressCallbacks } from './types';

type State =
  | { status: 'loading' }
  | { status: 'ready'; entries: HistoryEntry[] }
  /** Kein Verlauf für diesen Akteur (z. B. Gateway-Zeile im geteilten Netz) – Abschnitt entfällt. */
  | { status: 'hidden' }
  | { status: 'failed' };

/**
 * Verlauf einer einzelnen Adresse in der Seitenleiste. Lädt beim Öffnen über die Server Action
 * der Seite (`auditService.history(actor, 'address', …)`); Kunden erhalten dort Kunden-DTOs
 * (Akteur „Betreiber“, keine internen Felder). `version` löst nach dem Speichern ein Neuladen aus.
 */
export function AddressHistory({
  addressId,
  version,
  load,
}: {
  addressId: number;
  version: number;
  load: NonNullable<AddressCallbacks['history']>;
}) {
  const t = useTranslations('addresses');
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    load({ id: addressId }).then(
      (result) => {
        if (cancelled) return;
        if (result.ok) setState({ status: 'ready', entries: result.data.value });
        else if (result.error.status === 403 || result.error.status === 404) {
          setState({ status: 'hidden' });
        } else setState({ status: 'failed' });
      },
      () => {
        if (!cancelled) setState({ status: 'failed' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [addressId, version, load]);

  if (state.status === 'hidden') return null;
  return (
    <section
      aria-labelledby="address-history-title"
      className="grid gap-2"
      data-testid="address-history"
    >
      <h3 id="address-history-title" className="text-sm font-medium">
        {t('detail.history')}
      </h3>
      {state.status === 'loading' ? (
        <LoadingState rows={2} />
      ) : state.status === 'failed' ? (
        <p className="text-sm text-muted-foreground" role="status">
          {t('detail.historyFailed')}
        </p>
      ) : (
        <HistoryList entries={state.entries} title={null} entityHref={() => null} />
      )}
    </section>
  );
}
