'use client';

import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MAX_DHCP_RANGES } from '@/server/contracts/networks';
import { type DhcpRangeFormRow, emptyDhcpRow } from './form-state';

interface Props {
  value: DhcpRangeFormRow[];
  onChange: (rows: DhcpRangeFormRow[]) => void;
  errors?: Record<number, Record<string, string>>;
  disabled?: boolean;
}

/** Listeneditor der DHCP-Bereiche (von – bis, Beschreibung). */
export function DhcpRangesEditor({ value, onChange, errors = {}, disabled = false }: Props) {
  const t = useTranslations('networks');
  const tv = useTranslations('addresses.validation');
  const update = (index: number, patch: Partial<DhcpRangeFormRow>) =>
    onChange(value.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const errorText = (code: string | undefined) =>
    code ? (tv.has(code as never) ? tv(code as never) : tv('generic')) : null;

  return (
    <div className="grid gap-3" data-testid="dhcp-editor">
      {value.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('dhcp.empty')}</p>
      ) : null}
      {value.map((row, index) => {
        const id = `dhcp-${row.key}`;
        const err = errors[index] ?? {};
        return (
          <div
            key={row.key}
            className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[1fr_1fr_2fr_auto]"
          >
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-start`}>{t('dhcp.start')}</Label>
              <Input
                id={`${id}-start`}
                value={row.start}
                disabled={disabled}
                className="font-mono"
                spellCheck={false}
                aria-invalid={!!err.start}
                onChange={(event) => update(index, { start: event.target.value })}
              />
              {err.start ? (
                <p role="alert" className="text-xs text-destructive">
                  {errorText(err.start)}
                </p>
              ) : null}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-end`}>{t('dhcp.end')}</Label>
              <Input
                id={`${id}-end`}
                value={row.end}
                disabled={disabled}
                className="font-mono"
                spellCheck={false}
                aria-invalid={!!err.end}
                onChange={(event) => update(index, { end: event.target.value })}
              />
              {err.end ? (
                <p role="alert" className="text-xs text-destructive">
                  {errorText(err.end)}
                </p>
              ) : null}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-description`}>{t('dhcp.description')}</Label>
              <Input
                id={`${id}-description`}
                value={row.description}
                disabled={disabled}
                onChange={(event) => update(index, { description: event.target.value })}
              />
            </div>
            <div className="flex items-end">
              <Button
                type="button"
                variant="destructive"
                size="icon-sm"
                disabled={disabled}
                aria-label={t('dhcp.remove', { n: index + 1 })}
                onClick={() => onChange(value.filter((_, i) => i !== index))}
              >
                <Trash2 aria-hidden />
              </Button>
            </div>
          </div>
        );
      })}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || value.length >= MAX_DHCP_RANGES}
          onClick={() => onChange([...value, emptyDhcpRow()])}
        >
          <Plus aria-hidden /> {t('dhcp.add')}
        </Button>
      </div>
    </div>
  );
}
