'use client';

import { type ReactNode, useState } from 'react';
import { Lock } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import type { UserType } from '@/server/contracts/enums';
import { AddressStatusBadge } from './address-status';
import { AddressFields } from './address-fields';
import { AddressHistory } from './address-history';
import {
  type AddressFormValues,
  type FieldErrors,
  changedFields,
  fieldErrorsFromIssues,
  formFromAddress,
  parseUpdateForm,
} from './address-form';
import { type AddressCallbacks, type AnyAddressDto, isStaffAddress } from './types';
import { useOutcomeAction } from './use-outcome-action';

interface Props {
  address: AnyAddressDto | null;
  onOpenChange: (open: boolean) => void;
  userType: UserType;
  editable: ReadonlySet<string>;
  callbacks: AddressCallbacks;
  onDone: () => void;
  /** Eigene Verlaufsdarstellung der Seite; ohne sie lädt die Leiste über `callbacks.history`. */
  history?: ReactNode;
  /** Link auf „Netz bearbeiten“ – nur für Betreiber mit Recht (Gateway-Hinweis). */
  editNetworkHref?: string;
}

/** Seitenleiste mit Details, Bearbeitung und Verlauf einer Adresse. */
export function AddressDetailSheet({ address, onOpenChange, ...rest }: Props) {
  return (
    <Sheet open={address !== null} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md" data-testid="address-sheet">
        {address ? (
          <DetailForm
            key={`${address.id}-${address.version}`}
            address={address}
            onOpenChange={onOpenChange}
            {...rest}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function DetailForm({
  address,
  onOpenChange,
  userType,
  editable,
  callbacks,
  onDone,
  history,
  editNetworkHref,
}: Props & { address: AnyAddressDto }) {
  const t = useTranslations('addresses');
  const format = useFormatter();
  const { run, pending } = useOutcomeAction<AnyAddressDto>({ successMessage: t('toast.updated') });
  const [values, setValues] = useState<AddressFormValues>(() => formFromAddress(address));
  const [errors, setErrors] = useState<FieldErrors>({});

  const readOnly = address.status === 'gateway' || address.locked || !callbacks.update;
  const effective: ReadonlySet<string> = readOnly ? new Set() : editable;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!callbacks.update) return;
    const patch = changedFields(formFromAddress(address), values, editable);
    if (Object.keys(patch).length === 0) return onOpenChange(false);
    const parsed = parseUpdateForm(patch, userType, address.version);
    if (!parsed.ok) return setErrors(parsed.errors);
    setErrors({});
    const result = await run(() => callbacks.update!({ id: address.id, ...parsed.data }));
    if (result.ok) {
      onOpenChange(false);
      onDone();
    } else {
      setErrors(fieldErrorsFromIssues(result.error.errors ?? []));
    }
  }

  return (
    <form onSubmit={save} className="flex min-h-full flex-col gap-4" noValidate>
      <SheetHeader>
        <SheetTitle className="ip-text flex items-center gap-2">
          {address.status === 'gateway' ? <Lock className="size-4" aria-hidden /> : null}
          {address.address}
        </SheetTitle>
        <SheetDescription asChild>
          <div className="flex flex-wrap items-center gap-2">
            <AddressStatusBadge status={address.status} />
            {isStaffAddress(address) ? <span>{address.networkCidr}</span> : null}
            {isStaffAddress(address) && address.customer ? (
              <span>{address.customer.label}</span>
            ) : null}
          </div>
        </SheetDescription>
      </SheetHeader>

      <div className="grid gap-4 px-4">
        {address.status === 'gateway' ? (
          <p className="rounded-md border bg-muted/40 p-3 text-sm" role="note">
            {t('detail.gatewayNote')}{' '}
            {editNetworkHref ? (
              <Link href={editNetworkHref} className="font-medium underline">
                {t('detail.editNetwork')}
              </Link>
            ) : null}
          </p>
        ) : address.locked ? (
          <p className="rounded-md border bg-muted/40 p-3 text-sm" role="note">
            {userType === 'customer' && address.status === 'dhcp'
              ? t('detail.dhcpNote')
              : t('detail.lockedNote')}
          </p>
        ) : null}

        <AddressFields
          idPrefix="detail"
          values={values}
          errors={errors}
          editable={effective}
          onChange={(patch) => setValues((current) => ({ ...current, ...patch }))}
          statuses={
            userType === 'staff' ? ['assigned', 'reserved', 'dhcp'] : ['assigned', 'reserved']
          }
        />

        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <dt>{t('detail.updatedAt')}</dt>
          <dd>
            {format.dateTime(new Date(address.updatedAt), {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </dd>
          <dt>{t('detail.version')}</dt>
          <dd>{address.version}</dd>
        </dl>

        {history ? (
          <section aria-labelledby="address-history-title" className="grid gap-2">
            <h3 id="address-history-title" className="text-sm font-medium">
              {t('detail.history')}
            </h3>
            {history}
          </section>
        ) : callbacks.history ? (
          <AddressHistory
            addressId={address.id}
            version={address.version}
            load={callbacks.history}
          />
        ) : null}
      </div>

      <SheetFooter className="mt-auto">
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          {readOnly ? t('actions.close') : t('actions.cancel')}
        </Button>
        {readOnly ? null : (
          <Button type="submit" disabled={pending}>
            {t('actions.save')}
          </Button>
        )}
      </SheetFooter>
    </form>
  );
}
