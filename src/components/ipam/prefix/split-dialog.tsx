'use client';

import { useLocale, useTranslations } from 'next-intl';
import { type FormEvent, useId, useState } from 'react';
import { ErrorState } from '@/components/common/states';
import { useServerAction } from '@/components/common/use-server-action';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { formatCount } from '@/lib/client/format';
import {
  SPLIT_MAX_CHILDREN,
  type PrefixStaffDto,
  type SplitResultDto,
} from '@/server/contracts/prefixes';
import type { PrefixActions } from './types';

const PREVIEW_LIMIT = 8;

/**
 * „Aufteilen“ mit Probelauf: Der Knopf „Aufteilen“ wird erst nach einem Probelauf ohne Konflikte
 * für genau diese Präfixlänge freigeschaltet. Mehr als 1024 Kinder werden schon im Browser
 * abgewiesen (der Server prüft erneut).
 */
export function SplitDialog({
  open,
  onOpenChange,
  prefix,
  split,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prefix: Pick<PrefixStaffDto, 'id' | 'cidr' | 'prefixLen' | 'family' | 'version' | 'kind'>;
  split: PrefixActions['split'];
}) {
  const t = useTranslations('prefixes.split');
  const tCommon = useTranslations('common.actions');
  const locale = useLocale();
  const id = useId();
  const max = prefix.family === 4 ? 32 : 128;
  const min = prefix.prefixLen + 1;

  const [prefixLen, setPrefixLen] = useState(String(Math.min(max, min)));
  const [preview, setPreview] = useState<{ len: number; result: SplitResultDto } | null>(null);

  const dryRun = useServerAction(split, { successMessage: false, silentErrors: true });
  const apply = useServerAction(split, {
    successMessage: t('success', { cidr: prefix.cidr }),
    refreshOnSuccess: true,
    onSuccess: (data) => {
      if (data.applied) onOpenChange(false);
    },
  });

  const len = Number(prefixLen);
  const lenValid = Number.isInteger(len) && len >= min && len <= max;
  const childCount = lenValid ? 2 ** (len - prefix.prefixLen) : 0;
  const tooMany = lenValid && childCount > SPLIT_MAX_CHILDREN;
  const canRun = lenValid && !tooMany;
  const previewCurrent = preview && preview.len === len ? preview.result : null;
  const hasConflicts = !!previewCurrent && previewCurrent.conflicts.length > 0;

  const runDry = async (event: FormEvent) => {
    event.preventDefault();
    if (!canRun) return;
    const result = await dryRun.run({
      id: prefix.id,
      prefixLen: len,
      dryRun: true,
      version: prefix.version,
    });
    setPreview(result.ok ? { len, result: result.data } : null);
  };

  const runApply = () =>
    apply.run({ id: prefix.id, prefixLen: len, dryRun: false, version: prefix.version });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setPreview(null);
          dryRun.reset();
          apply.reset();
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description', { cidr: prefix.cidr })}</DialogDescription>
        </DialogHeader>

        <form onSubmit={runDry} className="flex flex-col gap-3" aria-label={t('title')}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-len`}>{t('prefixLen')}</Label>
            <div className="flex items-center gap-2">
              <span aria-hidden className="ip-text text-muted-foreground">
                /
              </span>
              <Input
                id={`${id}-len`}
                className="ip-text w-24"
                inputMode="numeric"
                value={prefixLen}
                onChange={(event) => setPrefixLen(event.target.value)}
                aria-invalid={!lenValid || tooMany}
                aria-describedby={`${id}-hint`}
              />
              <Button type="submit" variant="outline" disabled={!canRun || dryRun.pending}>
                {dryRun.pending ? <Spinner data-icon="inline-start" aria-hidden /> : null}
                {dryRun.pending ? t('previewing') : t('preview')}
              </Button>
            </div>
            <p id={`${id}-hint`} className="text-xs text-muted-foreground">
              {t('prefixLenHint', { min, max, limit: SPLIT_MAX_CHILDREN })}
            </p>
            {tooMany ? (
              <p role="alert" className="text-sm text-destructive">
                {t('tooMany', {
                  count: formatCount(childCount, locale),
                  limit: SPLIT_MAX_CHILDREN,
                })}
              </p>
            ) : null}
          </div>
        </form>

        {prefix.kind === 'network' ? (
          <p className="text-xs text-muted-foreground">{t('gatewayNote')}</p>
        ) : null}

        {dryRun.error ? <ErrorState error={dryRun.error} /> : null}
        {apply.error ? <ErrorState error={apply.error} /> : null}

        {previewCurrent ? (
          <section
            aria-label={t('preview')}
            className="flex flex-col gap-2"
            data-testid="split-preview"
          >
            <p className="text-sm font-medium">
              {t('previewResult', { count: previewCurrent.children.length })}
            </p>
            <ul className="ip-text grid max-h-32 grid-cols-2 gap-x-4 overflow-y-auto text-xs sm:grid-cols-3">
              {previewCurrent.children.slice(0, PREVIEW_LIMIT * 3).map((cidr) => (
                <li key={cidr}>{cidr}</li>
              ))}
            </ul>
            {previewCurrent.children.length > PREVIEW_LIMIT * 3 ? (
              <p className="text-xs text-muted-foreground">
                {t('previewMore', { count: previewCurrent.children.length - PREVIEW_LIMIT * 3 })}
              </p>
            ) : null}
            {hasConflicts ? (
              <div
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/5 p-2.5"
              >
                <p className="text-sm font-medium text-destructive">{t('conflicts')}</p>
                <p className="mb-1 text-xs text-muted-foreground">{t('conflictsHint')}</p>
                <ul className="flex flex-col gap-0.5 text-xs">
                  {previewCurrent.conflicts.map((conflict) => (
                    <li key={`${conflict.address}-${conflict.reason}`}>
                      <span className="ip-text font-medium">{conflict.address}</span> –{' '}
                      {t(conflict.reason === 'network' ? 'conflictNetwork' : 'conflictBroadcast', {
                        child: conflict.child,
                      })}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-xs text-success">{t('noConflicts')}</p>
            )}
          </section>
        ) : null}

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={apply.pending}>
            {tCommon('cancel')}
          </Button>
          <Button onClick={runApply} disabled={!previewCurrent || hasConflicts || apply.pending}>
            {apply.pending ? <Spinner data-icon="inline-start" aria-hidden /> : null}
            {t('apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
