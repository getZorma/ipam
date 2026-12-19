'use client';

import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';
import { EmptyState } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import type { PrefixStaffDto } from '@/server/contracts/prefixes';
import { KindBadge, StatusBadge, prefixHref } from './prefix-meta';
import { PrefixUsage } from './prefix-usage';
import type { PrefixActions } from './types';

interface NodeState {
  children?: PrefixStaffDto[];
  loading?: boolean;
  failed?: boolean;
}

const GRID =
  'grid items-center gap-x-3 grid-cols-[minmax(11rem,1.4fr)_6.5rem_minmax(6rem,1fr)_minmax(5rem,0.7fr)_minmax(6rem,0.8fr)_minmax(9rem,1.2fr)]';

/**
 * Prefix-Baum: oberste Ebene kommt vom Server, Kinder werden beim Aufklappen über die Action
 * `loadChildren` nachgeladen (Plan A §4.1). Filter (Familie/Standort) gelten auf jeder Ebene.
 * Wechselt der Filter, erzeugt die Seite die Komponente neu (`key`), der Zustand beginnt leer.
 */
export function PrefixTree({
  roots,
  loadChildren,
  family,
  siteId,
  emptyAction,
  filtered = false,
}: {
  roots: PrefixStaffDto[];
  loadChildren: PrefixActions['loadChildren'];
  family?: 4 | 6;
  siteId?: number;
  /** Aktion im Leerzustand, z. B. „Container anlegen“. */
  emptyAction?: React.ReactNode;
  /** Filter aktiv → anderer Leerzustandstext. */
  filtered?: boolean;
}) {
  const t = useTranslations('prefixes');
  const [nodes, setNodes] = useState<Record<number, NodeState>>({});
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());

  const toggle = useCallback(
    async (prefix: PrefixStaffDto) => {
      const isOpen = open.has(prefix.id);
      setOpen((prev) => {
        const next = new Set(prev);
        if (isOpen) next.delete(prefix.id);
        else next.add(prefix.id);
        return next;
      });
      if (isOpen || nodes[prefix.id]?.children || nodes[prefix.id]?.loading) return;
      setNodes((prev) => ({ ...prev, [prefix.id]: { loading: true } }));
      const result = await loadChildren({ parentId: prefix.id, family, siteId });
      setNodes((prev) => ({
        ...prev,
        [prefix.id]: result.ok ? { children: result.data } : { failed: true },
      }));
    },
    [open, nodes, loadChildren, family, siteId],
  );

  if (roots.length === 0) {
    return (
      <EmptyState
        title={filtered ? t('tree.emptyFiltered') : t('tree.empty')}
        description={filtered ? t('tree.emptyFilteredHint') : t('tree.emptyHint')}
        action={filtered ? undefined : emptyAction}
      />
    );
  }

  const renderLevel = (items: PrefixStaffDto[], depth: number) => (
    <ul>
      {items.map((prefix) => {
        const state = nodes[prefix.id];
        const expandable = prefix.kind === 'container' && (prefix.childCount ?? 1) > 0;
        const isOpen = open.has(prefix.id);
        return (
          <li key={prefix.id} data-testid={`prefix-node-${prefix.id}`}>
            <div
              className={cn(
                GRID,
                'min-h-9 border-b border-gridline px-1 text-sm transition-colors hover:bg-accent/50',
              )}
            >
              <div className="flex min-w-0 items-center gap-1" style={{ paddingLeft: depth * 20 }}>
                {expandable ? (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-expanded={isOpen}
                    aria-label={t(isOpen ? 'tree.collapse' : 'tree.expand', { cidr: prefix.cidr })}
                    onClick={() => toggle(prefix)}
                  >
                    {state?.loading ? (
                      <Spinner aria-hidden />
                    ) : (
                      <ChevronRight
                        aria-hidden
                        className={cn('transition-transform', isOpen && 'rotate-90')}
                      />
                    )}
                  </Button>
                ) : (
                  <span aria-hidden className="inline-block size-6 shrink-0" />
                )}
                <Link
                  href={prefixHref(prefix)}
                  className="ip-text min-w-0 truncate rounded-sm font-medium underline-offset-4 hover:underline"
                >
                  {prefix.cidr}
                </Link>
              </div>
              <div className="flex items-center gap-1">
                <KindBadge kind={prefix.kind} />
              </div>
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">{prefix.name ?? ''}</span>
                <StatusBadge status={prefix.status} />
              </div>
              <span className="truncate text-muted-foreground">{prefix.site?.code ?? ''}</span>
              <span className="truncate text-muted-foreground">
                {prefix.effectiveCustomer?.label ?? ''}
              </span>
              <PrefixUsage usage={prefix.usage} family={prefix.family} compact />
            </div>
            {isOpen ? (
              state?.children ? (
                state.children.length > 0 ? (
                  renderLevel(state.children, depth + 1)
                ) : (
                  <p
                    className="py-1.5 text-xs text-muted-foreground"
                    style={{ paddingLeft: depth * 20 + 44 }}
                  >
                    {t('tree.noChildren')}
                  </p>
                )
              ) : state?.failed ? (
                <p
                  role="alert"
                  className="py-1.5 text-xs text-destructive"
                  style={{ paddingLeft: depth * 20 + 44 }}
                >
                  {t('tree.loadFailed')}
                </p>
              ) : (
                <p
                  role="status"
                  className="py-1.5 text-xs text-muted-foreground"
                  style={{ paddingLeft: depth * 20 + 44 }}
                >
                  {t('tree.loadingChildren')}
                </p>
              )
            ) : null}
          </li>
        );
      })}
    </ul>
  );

  return (
    <div
      className="overflow-x-auto rounded-lg border bg-card"
      role="region"
      aria-label={t('tree.label')}
      tabIndex={0}
    >
      <div className="min-w-[56rem]">
        <div
          className={cn(
            GRID,
            'h-9 border-b bg-surface px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase',
          )}
          aria-hidden
        >
          <span className="pl-7">{t('columns.prefix')}</span>
          <span>{t('columns.kind')}</span>
          <span>{t('columns.name')}</span>
          <span>{t('columns.site')}</span>
          <span>{t('columns.customer')}</span>
          <span>{t('columns.usage')}</span>
        </div>
        <div className="px-0">{renderLevel(roots, 0)}</div>
      </div>
    </div>
  );
}
