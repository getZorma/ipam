'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { useProblemMessage } from '@/components/common/problem-message';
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
import { ALLOCATE_MAX_COUNT, type BulkResultDto } from '@/server/contracts/addresses';
import type { UserType } from '@/server/contracts/enums';
import { AddressFields, useIssueText } from './address-fields';
import {
  ADDRESS_PROBLEM_CODES,
  type AddressFormValues,
  type FieldErrors,
  emptyAddressForm,
  fieldErrorsFromIssues,
  parseAllocateForm,
  parseCreateForm,
} from './address-form';
import type { AddressCallbacks, AddressFields as Fields, AnyAddressDto, BulkInput } from './types';
import { useOutcomeAction } from './use-outcome-action';

export interface DialogBaseProps {
  networkId: number;
  userType: UserType;
  editable: ReadonlySet<string>;
  callbacks: AddressCallbacks;
  /** Nach erfolgreicher Änderung (Seite neu laden). */
  onDone: () => void;
}

const statusesFor = (userType: UserType) =>
  userType === 'staff'
    ? (['assigned', 'reserved', 'dhcp'] as const)
    : (['assigned', 'reserved'] as const);

// --- Adresse anlegen („Vergeben“ in einem freien Abschnitt) ------------------------------

export function CreateAddressDialog({
  open,
  onOpenChange,
  initialAddress,
  range,
  networkId,
  userType,
  editable,
  callbacks,
  onDone,
}: DialogBaseProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialAddress: string;
  /** Beschriftung des freien Abschnitts, z. B. „10.1.3.4–10.1.3.9“. */
  range?: string;
}) {
  const t = useTranslations('addresses');
  const problemText = useProblemMessage();
  // Fehler zeigt der Dialog selbst: am Feld bzw. über den Knöpfen – nicht zusätzlich als Toast.
  const { run, pending } = useOutcomeAction<AnyAddressDto>({
    successMessage: t('toast.created'),
    silentErrors: true,
  });
  const [values, setValues] = useState<AddressFormValues>(() => emptyAddressForm(initialAddress));
  const [errors, setErrors] = useState<FieldErrors>({});

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const parsed = parseCreateForm(values, userType);
    if (!parsed.ok) return setErrors(parsed.errors);
    if (!callbacks.create) return;
    setErrors({});
    const result = await run(() => callbacks.create!({ networkId, ...parsed.data }));
    if (result.ok) {
      onOpenChange(false);
      onDone();
      return;
    }
    const { error } = result;
    const fieldErrors = fieldErrorsFromIssues(error.errors ?? []);
    if (Object.keys(fieldErrors).length > 0) setErrors(fieldErrors);
    // Ablehnung der Adresse selbst (z. B. Gateway-IP, bereits belegt): Meldung am Adressfeld.
    else if (ADDRESS_PROBLEM_CODES.includes(error.code)) setErrors({ address: problemText(error) });
    // Den Step-up-Dialog zeigt `useServerAction` bereits – keine zweite Meldung.
    else if (error.code !== 'reauth_required') setErrors({ _form: problemText(error) });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t('create.title')}</DialogTitle>
            <DialogDescription>
              {range ? t('create.descriptionRange', { range }) : t('create.description')}
            </DialogDescription>
          </DialogHeader>
          <AddressFields
            idPrefix="create"
            values={values}
            errors={errors}
            editable={editable}
            onChange={(patch) => setValues((current) => ({ ...current, ...patch }))}
            withAddress
            statuses={statusesFor(userType)}
          />
          <ErrorSummary errors={errors} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('actions.cancel')}
            </Button>
            <Button type="submit" disabled={pending}>
              {t('create.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ErrorSummary({ errors }: { errors: FieldErrors }) {
  const issueText = useIssueText();
  if (!errors._form) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {issueText(errors._form)}
    </p>
  );
}

// --- Nächste freie IP --------------------------------------------------------------------

export function NextFreeDialog({
  open,
  onOpenChange,
  networkId,
  userType,
  editable,
  callbacks,
  onDone,
}: DialogBaseProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations('addresses');
  const { run, pending } = useOutcomeAction<AnyAddressDto[]>({
    successMessage: t('toast.allocated'),
  });
  const [count, setCount] = useState(1);
  const [preview, setPreview] = useState<{ count: number; addresses: string[] | null } | null>(
    null,
  );
  const [values, setValues] = useState<AddressFormValues>(() => emptyAddressForm());
  const [errors, setErrors] = useState<FieldErrors>({});

  // Vorschau laden, sobald der Dialog offen ist oder sich die Anzahl ändert. Der Zustand wird
  // nur in der Antwort gesetzt; „lädt“ ergibt sich aus `preview.count !== count`.
  useEffect(() => {
    if (!open || !callbacks.nextFree) return;
    let cancelled = false;
    void callbacks.nextFree({ networkId, count }).then((result) => {
      if (cancelled) return;
      setPreview({ count, addresses: result.ok ? result.data.value : null });
    });
    return () => {
      cancelled = true;
    };
  }, [open, count, networkId, callbacks]);

  const loaded = preview !== null && preview.count === count;
  const addresses = loaded ? preview.addresses : null;
  const previewError = loaded && addresses === null;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!callbacks.allocate) return;
    const parsed = parseAllocateForm(values, count, userType);
    if (!parsed.ok) return setErrors(parsed.errors);
    setErrors({});
    const result = await run(() => callbacks.allocate!({ networkId, ...parsed.data }));
    if (result.ok) {
      onOpenChange(false);
      onDone();
    } else {
      setErrors(fieldErrorsFromIssues(result.error.errors ?? []));
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t('nextFree.title')}</DialogTitle>
            <DialogDescription>{t('nextFree.description')}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="nextfree-count">{t('nextFree.count')}</Label>
            <Input
              id="nextfree-count"
              type="number"
              min={1}
              max={ALLOCATE_MAX_COUNT}
              value={count}
              className="w-28"
              onChange={(event) => {
                const next = Math.round(Number(event.target.value));
                if (Number.isFinite(next))
                  setCount(Math.min(ALLOCATE_MAX_COUNT, Math.max(1, next)));
              }}
            />
          </div>
          <div aria-live="polite" className="rounded-md border bg-muted/40 p-3 text-sm">
            <p className="mb-1 font-medium">{t('nextFree.preview')}</p>
            {previewError ? (
              <p className="text-destructive">{t('nextFree.previewFailed')}</p>
            ) : addresses === null ? (
              <p className="text-muted-foreground">{t('nextFree.loading')}</p>
            ) : addresses.length === 0 ? (
              <p className="text-muted-foreground">{t('nextFree.none')}</p>
            ) : (
              <p className="ip-text" data-testid="nextfree-preview">
                {addresses.length > 6
                  ? `${addresses.slice(0, 3).join(', ')} … ${addresses.slice(-2).join(', ')} (${addresses.length})`
                  : addresses.join(', ')}
              </p>
            )}
          </div>
          <AddressFields
            idPrefix="nextfree"
            values={values}
            errors={errors}
            editable={editable}
            onChange={(patch) => setValues((current) => ({ ...current, ...patch }))}
            statuses={statusesFor(userType)}
          />
          <ErrorSummary errors={errors} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('actions.cancel')}
            </Button>
            <Button type="submit" disabled={pending || !addresses || addresses.length === 0}>
              {t('nextFree.submit', { count })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// --- Mehrfachauswahl ---------------------------------------------------------------------

export function BulkEditDialog({
  open,
  onOpenChange,
  ids,
  userType,
  editable,
  callbacks,
  onDone,
}: Omit<DialogBaseProps, 'networkId'> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ids: number[];
}) {
  const t = useTranslations('addresses');
  const { run, pending } = useOutcomeAction<BulkResultDto>({
    successMessage: t('toast.bulkUpdated'),
  });
  const [status, setStatus] = useState('');
  const [description, setDescription] = useState('');
  const [lock, setLock] = useState('');

  const patch: Fields = {};
  if (status && editable.has('status')) patch.status = status as Fields['status'];
  if (description.trim() && editable.has('description')) patch.description = description.trim();
  if (lock && editable.has('staffLocked')) patch.staffLocked = lock === 'lock';
  const empty = Object.keys(patch).length === 0;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (empty || !callbacks.bulk) return;
    const input: BulkInput = { action: 'update', ids, patch };
    const result = await run(() => callbacks.bulk!(input));
    if (result.ok) {
      onOpenChange(false);
      onDone();
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('bulk.title', { count: ids.length })}</DialogTitle>
            <DialogDescription>{t('bulk.description')}</DialogDescription>
          </DialogHeader>
          {editable.has('status') ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="bulk-status">{t('fields.status')}</Label>
              <NativeSelect
                id="bulk-status"
                value={status}
                className="w-full"
                onChange={(event) => setStatus(event.target.value)}
              >
                <NativeSelectOption value="">{t('bulk.unchanged')}</NativeSelectOption>
                {statusesFor(userType).map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {t(`status.${value}`)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          {editable.has('description') ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="bulk-description">{t('fields.description')}</Label>
              <Input
                id="bulk-description"
                value={description}
                placeholder={t('bulk.unchanged')}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
          ) : null}
          {editable.has('staffLocked') ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="bulk-lock">{t('fields.staffLocked')}</Label>
              <NativeSelect
                id="bulk-lock"
                value={lock}
                className="w-full"
                onChange={(event) => setLock(event.target.value)}
              >
                <NativeSelectOption value="">{t('bulk.unchanged')}</NativeSelectOption>
                <NativeSelectOption value="lock">{t('bulk.lock')}</NativeSelectOption>
                <NativeSelectOption value="unlock">{t('bulk.unlock')}</NativeSelectOption>
              </NativeSelect>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('actions.cancel')}
            </Button>
            <Button type="submit" disabled={pending || empty}>
              {t('bulk.submit', { count: ids.length })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// --- Freigeben (einzeln und mehrfach) ----------------------------------------------------

export function ReleaseConfirmDialog({
  open,
  onOpenChange,
  targets,
  callbacks,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Adressen, die freigegeben werden; ein Eintrag ⇒ Einzelaktion, mehrere ⇒ Bulk. */
  targets: readonly AnyAddressDto[];
  callbacks: AddressCallbacks;
  onDone: () => void;
}) {
  const t = useTranslations('addresses');
  const { run } = useOutcomeAction<null | BulkResultDto>({ successMessage: t('toast.released') });

  async function confirm() {
    const [first] = targets;
    if (!first) return;
    const result =
      targets.length === 1 && callbacks.release
        ? await run(() => callbacks.release!({ id: first.id, version: first.version }))
        : callbacks.bulk
          ? await run(() => callbacks.bulk!({ action: 'release', ids: targets.map((a) => a.id) }))
          : null;
    // ConfirmDialog schließt sich nach Erfolg; bei Fehler bleibt er offen (Toast zeigt den Grund).
    if (!result?.ok) throw new Error('release_failed');
    onDone();
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      destructive
      title={t('release.title', { count: targets.length })}
      description={
        targets.length === 1
          ? t('release.descriptionOne', { address: targets[0]?.address ?? '' })
          : t('release.descriptionMany', { count: targets.length })
      }
      confirmLabel={t('release.confirm')}
      onConfirm={confirm}
    />
  );
}
