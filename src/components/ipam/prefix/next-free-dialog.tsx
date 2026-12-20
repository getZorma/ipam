'use client';

import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { type FormEvent, useId, useState } from 'react';
import { useServerAction } from '@/components/common/use-server-action';
import { ErrorState } from '@/components/common/states';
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
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { formatAddressCount } from '@/lib/client/format';
import type { FreeBlockDto, PrefixStaffDto } from '@/server/contracts/prefixes';
import { useVpnConflictHint } from '@/components/ipam/vpn/use-vpn-conflict-hint';
import type { PrefixActions, SiteRef } from './types';

type Strategy = 'first_fit' | 'best_fit';
const MAX_COUNT = 64;

/**
 * „Nächstes freies Netz“: Vorschau (ohne Sperre) → Block auswählen → Zuteilen. Das Zuteilen
 * wiederholt die Suche unter Adressraum-Sperre; der Server kann einen anderen Block wählen,
 * wenn sich zwischenzeitlich etwas geändert hat (Ergebnis zeigt das tatsächliche CIDR).
 */
export function NextFreeDialog({
  open,
  onOpenChange,
  container,
  sites,
  actions,
  canAllocate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  container: Pick<PrefixStaffDto, 'id' | 'cidr' | 'prefixLen' | 'family' | 'site'>;
  sites: SiteRef[];
  actions: Pick<PrefixActions, 'nextFree' | 'allocate'>;
  /** `prefix.allocate` – ohne dieses Recht gibt es nur die Vorschau. */
  canAllocate: boolean;
}) {
  const t = useTranslations('prefixes.nextFree');
  const tClose = useTranslations('common.actions');
  const locale = useLocale();
  const id = useId();
  const max = container.family === 4 ? 32 : 128;
  const min = container.prefixLen + 1;

  const [prefixLen, setPrefixLen] = useState(
    String(Math.min(max, Math.max(min, container.family === 4 ? 24 : 64))),
  );
  const [count, setCount] = useState('1');
  const [strategy, setStrategy] = useState<Strategy>('first_fit');
  const [blocks, setBlocks] = useState<FreeBlockDto[] | null>(null);
  const [picked, setPicked] = useState<FreeBlockDto | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [siteId, setSiteId] = useState(container.site ? String(container.site.id) : '');
  const [created, setCreated] = useState<{ id: number; cidr: string } | null>(null);

  const vpnConflictHint = useVpnConflictHint();
  const search = useServerAction(actions.nextFree, { successMessage: false, silentErrors: true });
  const allocate = useServerAction(actions.allocate, {
    successMessage: false,
    refreshOnSuccess: true,
  });

  const lenNumber = Number(prefixLen);
  const countNumber = Number(count);
  const lenValid = Number.isInteger(lenNumber) && lenNumber >= min && lenNumber <= max;
  const countValid = Number.isInteger(countNumber) && countNumber >= 1 && countNumber <= MAX_COUNT;

  const reset = () => {
    setBlocks(null);
    setPicked(null);
    setCreated(null);
    search.reset();
  };

  const runSearch = async (event: FormEvent) => {
    event.preventDefault();
    if (!lenValid || !countValid) return;
    setPicked(null);
    const result = await search.run({
      containerId: container.id,
      prefixLen: lenNumber,
      count: countNumber,
      strategy,
    });
    setBlocks(result.ok ? result.data : null);
  };

  const runAllocate = async (event: FormEvent) => {
    event.preventDefault();
    if (!picked) return;
    const result = await allocate.run({
      containerId: container.id,
      prefixLen: picked.prefixLen,
      strategy,
      name: name.trim() || null,
      description: description.trim() || null,
      siteId: siteId ? Number(siteId) : null,
    });
    if (result.ok) {
      setCreated(result.data);
      vpnConflictHint(result.data.vpnConflicts);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description', { cidr: container.cidr })}</DialogDescription>
        </DialogHeader>

        {created ? (
          <div className="flex flex-col gap-3" role="status">
            <p className="text-sm">
              {t('success')}: <span className="ip-text font-medium">{created.cidr}</span>
            </p>
            <DialogFooter>
              <Button variant="ghost" onClick={() => onOpenChange(false)}>
                {tClose('close')}
              </Button>
              <Button asChild>
                <Link href={`/networks/${created.id}`}>{t('networkLink')}</Link>
              </Button>
            </DialogFooter>
          </div>
        ) : picked ? (
          <form
            onSubmit={runAllocate}
            className="flex flex-col gap-3"
            aria-label={t('allocateTitle', { cidr: picked.cidr })}
          >
            <p className="text-sm font-medium">{t('allocateTitle', { cidr: picked.cidr })}</p>
            <p className="text-sm text-muted-foreground">{t('allocateHint')}</p>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-name`}>{t('allocateName')}</Label>
              <Input
                id={`${id}-name`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={100}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-desc`}>{t('allocateDescription')}</Label>
              <Input
                id={`${id}-desc`}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={500}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-site`}>{t('allocateSite')}</Label>
              <NativeSelect
                id={`${id}-site`}
                className="w-full"
                value={siteId}
                disabled={!!container.site}
                onChange={(e) => setSiteId(e.target.value)}
              >
                <NativeSelectOption value="">–</NativeSelectOption>
                {sites.map((site) => (
                  <NativeSelectOption key={site.id} value={String(site.id)}>
                    {site.code} – {site.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            {allocate.error ? <ErrorState error={allocate.error} /> : null}
            <DialogFooter className="items-center sm:justify-between">
              <Button asChild variant="link" size="sm" className="px-0">
                <Link href={`/networks/new?cidr=${encodeURIComponent(picked.cidr)}`}>
                  {t('allocateWithSettings')}
                </Link>
              </Button>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setPicked(null)}
                  disabled={allocate.pending}
                >
                  {tClose('back')}
                </Button>
                <Button type="submit" disabled={allocate.pending}>
                  {allocate.pending ? <Spinner data-icon="inline-start" aria-hidden /> : null}
                  {t('allocate')}
                </Button>
              </div>
            </DialogFooter>
          </form>
        ) : (
          <>
            <form
              onSubmit={runSearch}
              className="grid grid-cols-[1fr_1fr_auto] items-end gap-3"
              aria-label={t('title')}
            >
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-len`}>{t('prefixLen')}</Label>
                <div className="flex items-center gap-1">
                  <span aria-hidden className="ip-text text-muted-foreground">
                    /
                  </span>
                  <Input
                    id={`${id}-len`}
                    className="ip-text"
                    inputMode="numeric"
                    value={prefixLen}
                    onChange={(e) => setPrefixLen(e.target.value)}
                    aria-invalid={!lenValid}
                    aria-describedby={`${id}-len-hint`}
                  />
                </div>
                <p id={`${id}-len-hint`} className="text-xs text-muted-foreground">
                  {t('lengthRange', { min, max })}
                </p>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-count`}>{t('count')}</Label>
                <Input
                  id={`${id}-count`}
                  className="tabular"
                  inputMode="numeric"
                  value={count}
                  onChange={(e) => setCount(e.target.value)}
                  aria-invalid={!countValid}
                />
                <p className="text-xs text-muted-foreground">1–{MAX_COUNT}</p>
              </div>
              <Button
                type="submit"
                disabled={!lenValid || !countValid || search.pending}
                className="mb-5"
              >
                {search.pending ? <Spinner data-icon="inline-start" aria-hidden /> : null}
                {search.pending ? t('searching') : t('search')}
              </Button>
              <div className="col-span-3 flex flex-col gap-1.5">
                <Label htmlFor={`${id}-strategy`}>{t('strategy')}</Label>
                <NativeSelect
                  id={`${id}-strategy`}
                  className="w-full"
                  value={strategy}
                  onChange={(e) => setStrategy(e.target.value as Strategy)}
                >
                  <NativeSelectOption value="first_fit">{t('firstFit')}</NativeSelectOption>
                  <NativeSelectOption value="best_fit">{t('bestFit')}</NativeSelectOption>
                </NativeSelect>
              </div>
            </form>

            {search.error ? <ErrorState error={search.error} /> : null}
            {blocks ? (
              <section aria-label={t('results')} className="flex flex-col gap-2">
                <h3 className="text-sm font-medium">{t('results')}</h3>
                {blocks.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('noResult')}</p>
                ) : (
                  <ul className="max-h-60 divide-y divide-gridline overflow-y-auto rounded-md border">
                    {blocks.map((block) => (
                      <li
                        key={block.cidr}
                        className="flex items-center justify-between gap-3 px-3 py-1.5"
                      >
                        <span className="ip-text font-medium">{block.cidr}</span>
                        <span className="tabular text-xs text-muted-foreground">
                          {t('addresses', { size: formatAddressCount(block.size, locale) })}
                        </span>
                        {canAllocate ? (
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`${t('pick')} ${block.cidr}`}
                            onClick={() => setPicked(block)}
                          >
                            {t('pick')}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : null}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
