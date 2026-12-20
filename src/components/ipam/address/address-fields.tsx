'use client';

import { useTranslations } from 'next-intl';
import { useFieldMessage } from '@/components/common/problem-message';
import { IpInput } from '@/components/common/ip-input';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import type { AddressFormValues, FieldErrors } from './address-form';

/** Übersetzt einen Fehlercode (`invalid_ip_address`, `too_big` …) in einen Text (`common.validation`). */
export function useIssueText() {
  const fieldText = useFieldMessage();
  return (code: string | undefined): string | null =>
    code ? fieldText({ code, message: code }) : null;
}

interface AddressFieldsProps {
  idPrefix: string;
  values: AddressFormValues;
  errors?: FieldErrors;
  onChange: (patch: Partial<AddressFormValues>) => void;
  /** Felder, die der Akteur ändern darf (`capabilities.editableAddressFields`). */
  editable: ReadonlySet<string>;
  /** Adressfeld anzeigen (Anlegen) – in der Detailansicht ist die IP fest. */
  withAddress?: boolean;
  addressReadOnly?: boolean;
  statuses: readonly ('reserved' | 'assigned' | 'dhcp')[];
}

/** Formularfelder einer Adresse – gemeinsam für Anlegen, Belegen und Detailansicht. */
export function AddressFields({
  idPrefix,
  values,
  errors = {},
  onChange,
  editable,
  withAddress = false,
  addressReadOnly = false,
  statuses,
}: AddressFieldsProps) {
  const t = useTranslations('addresses');
  const issue = useIssueText();
  const field = (key: string, label: string, control: React.ReactNode) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${idPrefix}-${key}`}>{label}</Label>
      {control}
      {errors[key] ? (
        <p role="alert" className="text-xs text-destructive">
          {issue(errors[key])}
        </p>
      ) : null}
    </div>
  );
  const ro = (key: string) => !editable.has(key);

  return (
    <div className="grid gap-3">
      {withAddress
        ? field(
            'address',
            t('fields.address'),
            <IpInput
              id={`${idPrefix}-address`}
              value={values.address}
              readOnly={addressReadOnly}
              aria-invalid={errors.address ? true : undefined}
              onChange={(address) => onChange({ address })}
            />,
          )
        : null}
      {field(
        'status',
        t('fields.status'),
        <NativeSelect
          id={`${idPrefix}-status`}
          value={values.status}
          disabled={ro('status')}
          className="w-full"
          onChange={(event) =>
            onChange({ status: event.target.value as AddressFormValues['status'] })
          }
        >
          {statuses.map((status) => (
            <NativeSelectOption key={status} value={status}>
              {t(`status.${status}`)}
            </NativeSelectOption>
          ))}
        </NativeSelect>,
      )}
      {field(
        'hostname',
        t('fields.hostname'),
        <Input
          id={`${idPrefix}-hostname`}
          value={values.hostname}
          disabled={ro('hostname')}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!!errors.hostname}
          onChange={(event) => onChange({ hostname: event.target.value })}
        />,
      )}
      {field(
        'description',
        t('fields.description'),
        <Input
          id={`${idPrefix}-description`}
          value={values.description}
          disabled={ro('description')}
          aria-invalid={!!errors.description}
          onChange={(event) => onChange({ description: event.target.value })}
        />,
      )}
      {field(
        'mac',
        t('fields.mac'),
        <Input
          id={`${idPrefix}-mac`}
          value={values.mac}
          disabled={ro('mac')}
          autoComplete="off"
          spellCheck={false}
          placeholder="aa:bb:cc:dd:ee:ff"
          aria-invalid={!!errors.mac}
          onChange={(event) => onChange({ mac: event.target.value })}
          className="ip-text"
        />,
      )}
      {editable.has('staffLocked') ? (
        <div className="flex items-center gap-2">
          <Checkbox
            id={`${idPrefix}-staffLocked`}
            checked={values.staffLocked}
            onCheckedChange={(checked) => onChange({ staffLocked: checked === true })}
          />
          <Label htmlFor={`${idPrefix}-staffLocked`}>{t('fields.staffLocked')}</Label>
        </div>
      ) : null}
      {editable.has('internalNote')
        ? field(
            'internalNote',
            t('fields.internalNote'),
            <Textarea
              id={`${idPrefix}-internalNote`}
              value={values.internalNote}
              rows={3}
              onChange={(event) => onChange({ internalNote: event.target.value })}
            />,
          )
        : null}
    </div>
  );
}
