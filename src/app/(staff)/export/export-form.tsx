'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { CSV_DELIMITERS, EXPORT_KINDS } from '@/server/contracts/import-export';

/** Der Download läuft über den REST-Endpunkt (gestreamt, serverseitig gefiltert). */
export function ExportForm() {
  const t = useTranslations('importExport.export');
  const [kind, setKind] = useState<(typeof EXPORT_KINDS)[number]>('addresses');
  const [delimiter, setDelimiter] = useState<(typeof CSV_DELIMITERS)[number]>(';');
  const [family, setFamily] = useState('');
  const [prefixId, setPrefixId] = useState('');
  const [q, setQ] = useState('');

  const params = new URLSearchParams({ delimiter });
  if (family) params.set('family', family);
  if (prefixId.trim()) params.set('prefixId', prefixId.trim());
  if (q.trim()) params.set('q', q.trim());
  const href = `/api/v1/export/${kind}.csv?${params.toString()}`;

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => event.preventDefault()}>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="export-kind">{t('kind')}</Label>
        <NativeSelect
          id="export-kind"
          value={kind}
          onChange={(event) => setKind(event.target.value as typeof kind)}
        >
          {EXPORT_KINDS.map((value) => (
            <NativeSelectOption key={value} value={value}>
              {t(`kinds.${value}`)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="export-delimiter">{t('delimiter')}</Label>
        <NativeSelect
          id="export-delimiter"
          value={delimiter}
          onChange={(event) => setDelimiter(event.target.value as typeof delimiter)}
        >
          {CSV_DELIMITERS.map((value) => (
            <NativeSelectOption key={value} value={value}>
              {t(`delimiters.${value}`)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="export-family">{t('family')}</Label>
        <NativeSelect
          id="export-family"
          value={family}
          onChange={(event) => setFamily(event.target.value)}
        >
          <NativeSelectOption value="">{t('familyAll')}</NativeSelectOption>
          <NativeSelectOption value="4">IPv4</NativeSelectOption>
          <NativeSelectOption value="6">IPv6</NativeSelectOption>
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="export-prefix">{t('prefixId')}</Label>
        <Input
          id="export-prefix"
          inputMode="numeric"
          pattern="[0-9]*"
          value={prefixId}
          onChange={(event) => setPrefixId(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="export-q">{t('query')}</Label>
        <Input
          id="export-q"
          maxLength={100}
          value={q}
          onChange={(event) => setQ(event.target.value)}
        />
      </div>
      <div>
        <a className={buttonVariants()} href={href} download>
          {t('download')}
        </a>
      </div>
    </form>
  );
}
