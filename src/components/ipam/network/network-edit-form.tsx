'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { CidrInput } from '@/components/common/ip-input';
import { useProblemMessage } from '@/components/common/problem-message';
import { useOutcomeAction } from '@/components/ipam/address/use-outcome-action';
import type { Outcome } from '@/components/ipam/address/types';
import { useVpnConflictHint } from '@/components/ipam/vpn/use-vpn-conflict-hint';
import { DHCP_MODES, PREFIX_STATUSES } from '@/server/contracts/enums';
import {
  type CreateNetworkInput,
  type EditNetworkInput,
  type EditNetworkPreviewDto,
  type GatewayConflict,
  gatewayConflictSchema,
} from '@/server/contracts/networks';
import type { FieldIssue } from '@/server/contracts/problem';
import type { SiteRef, VlanRef } from '@/server/contracts/sites';
import { DhcpRangesEditor } from './dhcp-ranges-editor';
import { GatewayEditor } from './gateway-editor';
import { NetworkDiff } from './network-diff';
import {
  type EditExtras,
  type FormIssues,
  type NetworkFormValues,
  parseCreateInput,
  parseEditInput,
  rowErrors,
  topErrors,
} from './form-state';
import { useIssueText } from '../address/address-fields';

/** Platzhalter für Prüfung/Vorschau – die echte Begründung kommt erst auf der Prüfseite. */
const PREVIEW_REASON = 'Vorschau';

export type PreviewInput = { id: number } & Omit<EditNetworkInput, 'reason'>;
export type EditSubmitInput = { id: number } & EditNetworkInput;

export interface NetworkEditFormProps {
  mode: 'edit' | 'create';
  initial: NetworkFormValues;
  /** Nur `edit`: Prefix-ID und `prefix.version` des geladenen Netzes. */
  networkId?: number;
  version?: number;
  sites: readonly SiteRef[];
  /** VLANs je Standort-ID (VLAN muss zum Standort des Netzes gehören). */
  vlansBySite: Readonly<Record<number, readonly VlanRef[]>>;
  /** Recht `network.gateways`: ohne dieses Recht ist der Gateway-Editor gesperrt. */
  canEditGateways: boolean;
  cancelHref: string;
  /** Server Actions der Seite – die Komponente importiert keine Actions selbst. */
  onPreview?: (input: PreviewInput) => Promise<Outcome<EditNetworkPreviewDto>>;
  onEdit?: (input: EditSubmitInput) => Promise<Outcome<{ id: number }>>;
  /** `vpnConflicts`: Anzahl offener VPN-Überschneidungen des neuen Netzes (Hinweis, kein Fehler). */
  onCreate?: (input: CreateNetworkInput) => Promise<Outcome<{ id: number; vpnConflicts?: number }>>;
}

type Step = 'form' | 'review';

/**
 * „Netz bearbeiten“ / „Netz anlegen“: Formular (Basis, Gateways, DNS, DHCP) → Prüfseite mit
 * Differenz, Konfliktliste und Pflichtbegründung → Speichern (Re-Auth bei Gateway-Änderung).
 */
export function NetworkEditForm({
  mode,
  initial,
  networkId,
  version,
  sites,
  vlansBySite,
  canEditGateways,
  cancelHref,
  onPreview,
  onEdit,
  onCreate,
}: NetworkEditFormProps) {
  const t = useTranslations('networks');
  const issueText = useIssueText();
  const problemText = useProblemMessage();
  const previewAction = useOutcomeAction<EditNetworkPreviewDto>({ successMessage: false });
  const saveAction = useOutcomeAction<{ id: number; vpnConflicts?: number }>({
    successMessage: mode === 'edit' ? t('toast.saved') : t('toast.created'),
    // Fehler zeigt das Formular selbst (Konfliktliste, Feldfehler, Meldung unter der Begründung).
    silentErrors: true,
  });
  const pending = previewAction.pending || saveAction.pending;
  const router = useRouter();
  const vpnConflictHint = useVpnConflictHint();

  const [values, setValues] = useState<NetworkFormValues>(initial);
  const [step, setStep] = useState<Step>('form');
  const [issues, setIssues] = useState<FormIssues>([]);
  const [preview, setPreview] = useState<EditNetworkPreviewDto | null>(null);
  const [reason, setReason] = useState('');
  const [removedMode, setRemovedMode] = useState<'reserve' | 'release'>('reserve');
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set());
  const [serverError, setServerError] = useState<string | null>(null);

  const set = (patch: Partial<NetworkFormValues>) =>
    setValues((current) => ({ ...current, ...patch }));
  const top = useMemo(() => topErrors(issues), [issues]);
  const gatewayErrors = useMemo(() => rowErrors(issues, 'gateways'), [issues]);
  const dhcpErrors = useMemo(() => rowErrors(issues, 'dhcpRanges'), [issues]);
  const siteVlans = values.siteId ? (vlansBySite[Number(values.siteId)] ?? []) : [];
  const edit = mode === 'edit';

  const extras = (finalReason: string): EditExtras => ({
    version: version ?? 1,
    reason: finalReason,
    removedGatewayMode: removedMode,
    confirmTakeover: [...confirmed],
  });

  async function toReview(event: React.FormEvent) {
    event.preventDefault();
    if (edit) {
      const parsed = parseEditInput(values, extras(PREVIEW_REASON));
      if (!parsed.ok) return setIssues(parsed.issues);
      setIssues([]);
      if (!onPreview || networkId === undefined) return;
      const { reason: _reason, ...previewInput } = parsed.data;
      const result = await previewAction.run(() => onPreview({ id: networkId, ...previewInput }));
      if (!result.ok) return;
      setPreview(result.data.value);
      setConfirmed(new Set());
      setStep('review');
    } else {
      const parsed = parseCreateInput(values, '');
      if (!parsed.ok) {
        // `reason` fehlt hier noch bewusst – es wird erst auf der Prüfseite erfragt.
        const real = parsed.issues.filter((issue) => issue.path !== 'reason');
        if (real.length > 0) return setIssues(real);
      }
      setIssues([]);
      setStep('review');
    }
  }

  const unresolved = (preview?.conflicts ?? []).filter(
    (conflict) =>
      !(conflict.code === 'occupied' && conflict.resolvable && confirmed.has(conflict.address)),
  );
  const gatewaysTouched = edit ? (preview?.gatewaysChanged ?? false) : values.gateways.length > 0;
  const reasonValid = reason.trim().length >= 5;
  const reasonRequired = edit || values.gateways.length > 0;
  const canSave = (!reasonRequired || reasonValid) && unresolved.length === 0 && !pending;
  const removedGateways = preview?.gateways.some((change) => change.change === 'removed') ?? false;

  async function save() {
    if (edit) {
      if (!onEdit || networkId === undefined) return;
      const parsed = parseEditInput(values, extras(reason.trim()));
      if (!parsed.ok) {
        setIssues(parsed.issues);
        return setStep('form');
      }
      return afterSave(await saveAction.run(() => onEdit({ id: networkId, ...parsed.data })));
    }
    if (!onCreate) return;
    const parsed = parseCreateInput(values, reason.trim());
    if (!parsed.ok) {
      setIssues(parsed.issues);
      return setStep('form');
    }
    afterSave(await saveAction.run(() => onCreate(parsed.data)));
  }

  function afterSave(result: Outcome<{ id: number; vpnConflicts?: number }>) {
    if (result.ok) {
      vpnConflictHint(result.data.value.vpnConflicts);
      router.push(`/networks/${result.data.value.id}`);
      return;
    }
    const { error } = result;
    if (error.code === 'gateway_conflict') {
      const parsed = gatewayConflictSchema.array().safeParse(error.details?.conflicts);
      if (parsed.success)
        setPreview((current) =>
          current ? { ...current, conflicts: parsed.data as GatewayConflict[] } : current,
        );
    } else if (error.code === 'validation_failed') {
      setIssues((error.errors ?? []) as FieldIssue[]);
      setStep('form');
    }
    setServerError(error.code === 'reauth_required' ? null : problemText(error));
  }

  const field = (key: string, label: string, control: React.ReactNode) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`net-${key}`}>{label}</Label>
      {control}
      {top[key] ? (
        <p role="alert" className="text-xs text-destructive">
          {issueText(top[key])}
        </p>
      ) : null}
    </div>
  );

  if (step === 'review') {
    return (
      <div className="grid gap-6" data-testid="network-review">
        <Card>
          <CardHeader>
            <CardTitle>{t('review.title')}</CardTitle>
            <CardDescription>
              {edit ? t('review.description') : t('review.createDescription')}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-6">
            {edit && preview ? (
              <NetworkDiff
                preview={preview}
                confirmed={confirmed}
                onToggleTakeover={(address, on) =>
                  setConfirmed((current) => {
                    const next = new Set(current);
                    if (on) next.add(address);
                    else next.delete(address);
                    return next;
                  })
                }
              />
            ) : (
              <CreateSummary values={values} />
            )}

            {edit && removedGateways ? (
              <fieldset className="grid gap-2">
                <legend className="text-sm font-medium">{t('review.removedMode')}</legend>
                {(['reserve', 'release'] as const).map((option) => (
                  <label key={option} className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="removedGatewayMode"
                      value={option}
                      checked={removedMode === option}
                      onChange={() => setRemovedMode(option)}
                    />
                    {t(`review.removed.${option}`)}
                  </label>
                ))}
              </fieldset>
            ) : null}

            <div className="grid gap-1.5">
              <Label htmlFor="net-reason">
                {t('review.reason')}
                {reasonRequired ? ' *' : ''}
              </Label>
              <Textarea
                id="net-reason"
                value={reason}
                rows={3}
                required={reasonRequired}
                aria-invalid={reasonRequired && reason.length > 0 && !reasonValid}
                onChange={(event) => setReason(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {gatewaysTouched ? t('review.reasonHintGateways') : t('review.reasonHint')}
              </p>
            </div>

            {serverError ? (
              <p role="alert" className="text-sm text-destructive">
                {serverError}
              </p>
            ) : null}

            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setStep('form')}>
                {t('review.back')}
              </Button>
              <Button type="button" disabled={!canSave} onClick={() => void save()}>
                {t(edit ? 'review.save' : 'review.create')}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <form onSubmit={toReview} className="grid gap-6" noValidate data-testid="network-form">
      {issues.length > 0 && top._form ? (
        <p role="alert" className="text-sm text-destructive">
          {issueText(top._form)}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t('form.basis')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {field(
            'cidr',
            t('form.cidr'),
            <CidrInput
              id="net-cidr"
              value={values.cidr}
              readOnly={edit}
              aria-invalid={top.cidr ? true : undefined}
              onChange={(cidr) => set({ cidr })}
            />,
          )}
          {field(
            'name',
            t('form.name'),
            <Input
              id="net-name"
              value={values.name}
              onChange={(event) => set({ name: event.target.value })}
            />,
          )}
          {field(
            'siteId',
            t('form.site'),
            <NativeSelect
              id="net-siteId"
              value={values.siteId}
              className="w-full"
              onChange={(event) => {
                const siteId = event.target.value;
                const stillValid =
                  siteId !== '' &&
                  (vlansBySite[Number(siteId)] ?? []).some(
                    (vlan) => String(vlan.id) === values.vlanId,
                  );
                set({ siteId, vlanId: stillValid ? values.vlanId : '' });
              }}
            >
              <NativeSelectOption value="">{t('form.noSite')}</NativeSelectOption>
              {sites.map((site) => (
                <NativeSelectOption key={site.id} value={String(site.id)}>
                  {site.code} – {site.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>,
          )}
          {field(
            'vlanId',
            t('form.vlan'),
            <NativeSelect
              id="net-vlanId"
              value={values.vlanId}
              disabled={!values.siteId}
              className="w-full"
              onChange={(event) => set({ vlanId: event.target.value })}
            >
              <NativeSelectOption value="">{t('form.noVlan')}</NativeSelectOption>
              {siteVlans.map((vlan) => (
                <NativeSelectOption key={vlan.id} value={String(vlan.id)}>
                  {vlan.vid} – {vlan.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>,
          )}
          {field(
            'status',
            t('form.status'),
            <NativeSelect
              id="net-status"
              value={values.status}
              className="w-full"
              onChange={(event) =>
                set({ status: event.target.value as NetworkFormValues['status'] })
              }
            >
              {PREFIX_STATUSES.map((status) => (
                <NativeSelectOption key={status} value={status}>
                  {t(`status.${status}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>,
          )}
          {field(
            'description',
            t('form.description'),
            <Input
              id="net-description"
              value={values.description}
              onChange={(event) => set({ description: event.target.value })}
            />,
          )}
          <div className="sm:col-span-2">
            {field(
              'internalNote',
              t('form.internalNote'),
              <Textarea
                id="net-internalNote"
                rows={3}
                value={values.internalNote}
                onChange={(event) => set({ internalNote: event.target.value })}
              />,
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('form.gateways')}</CardTitle>
          <CardDescription>
            {canEditGateways ? t('form.gatewaysHint') : t('form.gatewaysForbidden')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <GatewayEditor
            value={values.gateways}
            onChange={(gateways) => set({ gateways })}
            errors={gatewayErrors}
            disabled={!canEditGateways}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('form.dns')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {field(
            'dnsDomain',
            t('form.dnsDomain'),
            <Input
              id="net-dnsDomain"
              value={values.dnsDomain}
              aria-invalid={!!top.dnsDomain}
              onChange={(event) => set({ dnsDomain: event.target.value })}
            />,
          )}
          {field(
            'dnsServers',
            t('form.dnsServers'),
            <Textarea
              id="net-dnsServers"
              rows={3}
              value={values.dnsServers}
              className="ip-text"
              placeholder={t('form.dnsServersHint')}
              aria-invalid={!!top.dnsServers}
              onChange={(event) => set({ dnsServers: event.target.value })}
            />,
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('form.dhcp')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {field(
              'dhcpMode',
              t('form.dhcpMode'),
              <NativeSelect
                id="net-dhcpMode"
                value={values.dhcpMode}
                className="w-full"
                onChange={(event) =>
                  set({ dhcpMode: event.target.value as NetworkFormValues['dhcpMode'] })
                }
              >
                {DHCP_MODES.map((mode) => (
                  <NativeSelectOption key={mode} value={mode}>
                    {t(`dhcpMode.${mode}`)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>,
            )}
            {field(
              'dhcpNote',
              t('form.dhcpNote'),
              <Input
                id="net-dhcpNote"
                value={values.dhcpNote}
                onChange={(event) => set({ dhcpNote: event.target.value })}
              />,
            )}
          </div>
          <DhcpRangesEditor
            value={values.dhcpRanges}
            onChange={(dhcpRanges) => set({ dhcpRanges })}
            errors={dhcpErrors}
          />
        </CardContent>
      </Card>

      <div className="flex flex-wrap justify-end gap-2">
        <Button asChild variant="outline">
          <Link href={cancelHref}>{t('form.cancel')}</Link>
        </Button>
        <Button type="submit" disabled={pending}>
          {t('form.continue')}
        </Button>
      </div>
    </form>
  );
}

function CreateSummary({ values }: { values: NetworkFormValues }) {
  const t = useTranslations('networks');
  return (
    <div className="grid gap-3 text-sm" data-testid="create-summary">
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">{t('form.cidr')}</dt>
        <dd className="ip-text">{values.cidr}</dd>
        <dt className="text-muted-foreground">{t('form.name')}</dt>
        <dd>{values.name || '–'}</dd>
        <dt className="text-muted-foreground">{t('form.gateways')}</dt>
        <dd>
          {values.gateways.length === 0
            ? t('settings.noGateways')
            : values.gateways.map((g) => `${g.address} (${t(`gatewayRole.${g.role}`)})`).join(', ')}
        </dd>
        <dt className="text-muted-foreground">{t('form.dhcpMode')}</dt>
        <dd>{t(`dhcpMode.${values.dhcpMode}`)}</dd>
      </dl>
    </div>
  );
}
