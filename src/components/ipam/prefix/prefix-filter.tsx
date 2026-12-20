'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Label } from '@/components/ui/label';
import type { SiteRef } from '@/server/contracts/sites';

/** Filter Familie/Standort: schreibt in die URL (`?family=4&site=1`), die Seite lädt neu. */
export function PrefixFilter({ sites }: { sites: SiteRef[] }) {
  const t = useTranslations('prefixes.filter');
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const id = useId();
  const family = params.get('family') ?? '';
  const site = params.get('site') ?? '';

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname);
  };

  return (
    <form
      role="search"
      aria-label={t('label')}
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => event.preventDefault()}
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-family`} className="text-xs text-muted-foreground">
          {t('family')}
        </Label>
        <NativeSelect
          id={`${id}-family`}
          size="sm"
          value={family}
          onChange={(event) => update('family', event.target.value)}
        >
          <NativeSelectOption value="">{t('familyAll')}</NativeSelectOption>
          <NativeSelectOption value="4">{t('family4')}</NativeSelectOption>
          <NativeSelectOption value="6">{t('family6')}</NativeSelectOption>
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-site`} className="text-xs text-muted-foreground">
          {t('site')}
        </Label>
        <NativeSelect
          id={`${id}-site`}
          size="sm"
          value={site}
          onChange={(event) => update('site', event.target.value)}
        >
          <NativeSelectOption value="">{t('siteAll')}</NativeSelectOption>
          {sites.map((s) => (
            <NativeSelectOption key={s.id} value={String(s.id)}>
              {s.code} – {s.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {family || site ? (
        <Button type="button" variant="ghost" size="sm" onClick={() => router.replace(pathname)}>
          {t('reset')}
        </Button>
      ) : null}
    </form>
  );
}
