'use client';

import { useTranslations } from 'next-intl';
import { type ComponentProps, useId, useState } from 'react';
import { Input } from '@/components/ui/input';
import { formatNetmask, rangeSize } from '@/lib/ip';
import { formatAddressCount } from '@/lib/client/format';
import { cn } from '@/lib/utils';
import {
  type CidrConstraints,
  type IpFamilyConstraint,
  type IpValidation,
  validateCidr,
  validateIpAddress,
} from './ip-validation';

interface BaseProps extends Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'type' | 'size'> {
  value: string;
  onChange: (value: string) => void;
  /**
   * Eingabe beim Verlassen des Feldes prüfen (Standard) und gültige Werte in die kanonische
   * Schreibweise umwandeln (z. B. `2001:DB8:0:0::1` → `2001:db8::1`).
   */
  normalizeOnBlur?: boolean;
  /** Eigene Fehlermeldung des Feldes anzeigen (Standard). Aus, wenn `FormField` sie zeigt. */
  showError?: boolean;
}

function useValidatedInput<T>(props: BaseProps, validate: (text: string) => IpValidation<T>) {
  const { value, onChange, onBlur, normalizeOnBlur = true, showError = true } = props;
  const [touched, setTouched] = useState(false);
  const result = validate(value);
  const externallyInvalid = props['aria-invalid'] === true || props['aria-invalid'] === 'true';
  const invalid = !result.ok && (touched || externallyInvalid);
  return {
    result,
    invalid: invalid || externallyInvalid,
    showInternalError: showError && !externallyInvalid && !result.ok && touched,
    handleBlur: (event: Parameters<NonNullable<typeof onBlur>>[0]) => {
      setTouched(true);
      const checked = validate(event.currentTarget.value);
      if (normalizeOnBlur && checked.ok && checked.canonical !== event.currentTarget.value) {
        onChange(checked.canonical);
      }
      onBlur?.(event);
    },
    handleChange: (text: string) => onChange(text),
  };
}

function ErrorText({
  id,
  result,
}: {
  id: string;
  result: Extract<IpValidation<unknown>, { ok: false }>;
}) {
  const t = useTranslations('common.validation');
  return (
    <p id={id} role="alert" className="mt-1 text-xs text-destructive">
      {t(result.code, result.values)}
    </p>
  );
}

const inputClass = 'ip-text';

export interface IpInputProps extends BaseProps {
  /** Erlaubte Adressfamilie. */
  family?: IpFamilyConstraint;
}

/**
 * Eingabefeld für eine IP-Adresse (IPv4 oder IPv6). Prüft mit `@/lib/ip` im Browser; der Server
 * prüft dieselbe Regel erneut. Kompatibel mit `Controller`/`field` von react-hook-form.
 */
export function IpInput({ family = 'any', className, ...props }: IpInputProps) {
  const {
    value,
    onChange: _onChange,
    normalizeOnBlur: _n,
    showError: _s,
    onBlur: _b,
    ...rest
  } = props;
  const errorId = useId();
  const v = useValidatedInput(props, (text) => validateIpAddress(text, family));
  return (
    <div className="w-full">
      <Input
        type="text"
        inputMode="text"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder={family === 6 ? '2001:db8::1' : '10.0.0.1'}
        {...rest}
        value={value}
        onChange={(event) => v.handleChange(event.target.value)}
        onBlur={v.handleBlur}
        aria-invalid={v.invalid || undefined}
        aria-describedby={
          [rest['aria-describedby'], v.showInternalError ? errorId : undefined]
            .filter(Boolean)
            .join(' ') || undefined
        }
        className={cn(inputClass, className)}
      />
      {v.showInternalError && !v.result.ok ? <ErrorText id={errorId} result={v.result} /> : null}
    </div>
  );
}

export interface CidrInputProps extends BaseProps, CidrConstraints {
  /** Maske und Adressanzahl unter dem Feld anzeigen (Standard), solange die Eingabe gültig ist. */
  showSummary?: boolean;
}

/** Eingabefeld für einen Netzbereich (CIDR, strikt ohne gesetzte Host-Bits). */
export function CidrInput({
  family = 'any',
  minPrefixLen,
  maxPrefixLen,
  showSummary = true,
  className,
  ...props
}: CidrInputProps) {
  const t = useTranslations('common.ip');
  const {
    value,
    onChange: _onChange,
    normalizeOnBlur: _n,
    showError: _s,
    onBlur: _b,
    ...rest
  } = props;
  const errorId = useId();
  const v = useValidatedInput(props, (text) =>
    validateCidr(text, { family, minPrefixLen, maxPrefixLen }),
  );
  const prefix = v.result.ok ? v.result.value : null;
  return (
    <div className="w-full">
      <Input
        type="text"
        inputMode="text"
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder={family === 6 ? '2001:db8::/48' : '10.0.0.0/24'}
        {...rest}
        value={value}
        onChange={(event) => v.handleChange(event.target.value)}
        onBlur={v.handleBlur}
        aria-invalid={v.invalid || undefined}
        aria-describedby={
          [rest['aria-describedby'], v.showInternalError ? errorId : undefined]
            .filter(Boolean)
            .join(' ') || undefined
        }
        className={cn(inputClass, className)}
      />
      {v.showInternalError && !v.result.ok ? <ErrorText id={errorId} result={v.result} /> : null}
      {showSummary && prefix && !v.invalid ? (
        <p className="ip-text mt-1 text-xs text-muted-foreground" data-testid="cidr-summary">
          {prefix.family === 4
            ? `${t('netmask', { mask: formatNetmask(4, prefix.prefixLen) })} · `
            : ''}
          {t('addresses', { count: formatAddressCount(rangeSize(prefix)) })}
        </p>
      ) : null}
    </div>
  );
}
