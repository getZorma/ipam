'use client';

import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { GATEWAY_ROLES, type GatewayRole } from '@/server/contracts/enums';
import { MAX_GATEWAYS_PER_NETWORK } from '@/server/contracts/networks';
import { type GatewayFormRow, emptyGatewayRow } from './form-state';

interface GatewayEditorProps {
  value: GatewayFormRow[];
  onChange: (rows: GatewayFormRow[]) => void;
  /** Fehlercodes je Zeile und Feld (`{ 0: { address: 'invalid_ip_address' } }`). */
  errors?: Record<number, Record<string, string>>;
  disabled?: boolean;
}

/** Listeneditor der Gateways: Adresse, Rolle, Gruppe, Priorität, Gerät, Standardroute. */
export function GatewayEditor({
  value,
  onChange,
  errors = {},
  disabled = false,
}: GatewayEditorProps) {
  const t = useTranslations('networks');
  const tv = useTranslations('addresses.validation');
  const update = (index: number, patch: Partial<GatewayFormRow>) =>
    onChange(value.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= value.length) return;
    const next = [...value];
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
  };
  const errorText = (code: string | undefined) =>
    code ? (tv.has(code as never) ? tv(code as never) : tv('generic')) : null;

  return (
    <div className="grid gap-3" data-testid="gateway-editor">
      {value.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('gateways.empty')}</p>
      ) : null}
      <ol className="grid gap-3">
        {value.map((row, index) => {
          const rowErr = errors[index] ?? {};
          const id = `gw-${row.key}`;
          return (
            <li
              key={row.key}
              className="grid gap-3 rounded-lg border p-3 sm:grid-cols-6"
              data-testid="gateway-row"
            >
              <div className="grid gap-1.5 sm:col-span-2">
                <Label htmlFor={`${id}-address`}>{t('gateways.address')}</Label>
                <Input
                  id={`${id}-address`}
                  value={row.address}
                  disabled={disabled}
                  className="font-mono"
                  spellCheck={false}
                  autoComplete="off"
                  aria-invalid={!!rowErr.address}
                  onChange={(event) => update(index, { address: event.target.value })}
                />
                {rowErr.address ? (
                  <p role="alert" className="text-xs text-destructive">
                    {errorText(rowErr.address)}
                  </p>
                ) : null}
              </div>
              <div className="grid gap-1.5 sm:col-span-2">
                <Label htmlFor={`${id}-role`}>{t('gateways.role')}</Label>
                <NativeSelect
                  id={`${id}-role`}
                  value={row.role}
                  disabled={disabled}
                  className="w-full"
                  onChange={(event) => update(index, { role: event.target.value as GatewayRole })}
                >
                  {GATEWAY_ROLES.map((role) => (
                    <NativeSelectOption key={role} value={role}>
                      {t(`gatewayRole.${role}`)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-group`}>{t('gateways.group')}</Label>
                <Input
                  id={`${id}-group`}
                  type="number"
                  min={0}
                  max={4095}
                  value={row.groupNo}
                  disabled={disabled}
                  aria-invalid={!!rowErr.groupNo}
                  onChange={(event) => update(index, { groupNo: event.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-priority`}>{t('gateways.priority')}</Label>
                <Input
                  id={`${id}-priority`}
                  type="number"
                  min={0}
                  max={255}
                  value={row.priority}
                  disabled={disabled}
                  aria-invalid={!!rowErr.priority}
                  onChange={(event) => update(index, { priority: event.target.value })}
                />
              </div>
              <div className="grid gap-1.5 sm:col-span-3">
                <Label htmlFor={`${id}-device`}>{t('gateways.device')}</Label>
                <Input
                  id={`${id}-device`}
                  value={row.device}
                  disabled={disabled}
                  onChange={(event) => update(index, { device: event.target.value })}
                />
              </div>
              <div className="flex items-end gap-2 sm:col-span-3">
                <div className="flex flex-1 items-center gap-2 pb-1.5">
                  <Checkbox
                    id={`${id}-default`}
                    checked={row.isDefaultRoute}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      update(index, { isDefaultRoute: checked === true })
                    }
                  />
                  <Label htmlFor={`${id}-default`}>{t('gateways.defaultRoute')}</Label>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled || index === 0}
                  aria-label={t('gateways.moveUp', { n: index + 1 })}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled || index === value.length - 1}
                  aria-label={t('gateways.moveDown', { n: index + 1 })}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="icon-sm"
                  disabled={disabled}
                  aria-label={t('gateways.remove', { n: index + 1 })}
                  onClick={() => onChange(value.filter((_, i) => i !== index))}
                >
                  <Trash2 aria-hidden />
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || value.length >= MAX_GATEWAYS_PER_NETWORK}
          onClick={() => onChange([...value, emptyGatewayRow()])}
        >
          <Plus aria-hidden /> {t('gateways.add')}
        </Button>
      </div>
    </div>
  );
}
