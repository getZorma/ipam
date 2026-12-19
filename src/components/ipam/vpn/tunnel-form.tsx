'use client';

import { Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormActions, FormRootError } from '@/components/common/form';
import { CidrInput, IpInput } from '@/components/common/ip-input';
import { useFieldMessage } from '@/components/common/problem-message';
import { useServerAction } from '@/components/common/use-server-action';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  VPN_ROUTE_DIRECTIONS,
  VPN_ROUTE_KINDS,
  VPN_ROUTING_MODES,
  VPN_TUNNEL_STATUSES,
  VPN_TUNNEL_TYPES,
  type VpnRouteDirection,
  type VpnRouteKind,
  type VpnRoutingMode,
  type VpnTunnelStatus,
  type VpnTunnelType,
} from '@/server/contracts/enums';
import type { VpnConflictDto, VpnEndpointDto, VpnTunnelDto } from '@/server/contracts/vpn';
import { ConflictTable } from './conflict-table';
import type { PoolOption, SiteOption, VpnAction } from './types';

const ENDPOINT_FIELDS = [
  'deviceName',
  'publicEndpoint',
  'port',
  'tunnelIp',
  'publicKey',
  'ikeId',
  'asn',
  'keepalive',
  'gatewayId',
] as const;
type EndpointField = (typeof ENDPOINT_FIELDS)[number];
type EndpointState = Record<EndpointField, string>;
const NUMERIC_FIELDS = new Set<EndpointField>(['port', 'asn', 'keepalive', 'gatewayId']);

interface RouteState {
  key: number;
  direction: VpnRouteDirection;
  kind: VpnRouteKind;
  prefixId: string;
  cidr: string;
  metric: string;
  nat: boolean;
}

const emptyEndpoint = (): EndpointState =>
  Object.fromEntries(ENDPOINT_FIELDS.map((f) => [f, ''])) as EndpointState;

const endpointFromDto = (e: VpnEndpointDto): EndpointState =>
  Object.fromEntries(
    ENDPOINT_FIELDS.map((f) => [f, e[f] === null || e[f] === undefined ? '' : String(e[f])]),
  ) as EndpointState;

const toNumber = (v: string) => (v.trim() === '' ? null : Number(v));
const toText = (v: string) => (v.trim() === '' ? null : v.trim());

function endpointInput(state: EndpointState) {
  return Object.fromEntries(
    ENDPOINT_FIELDS.map((f) => [f, NUMERIC_FIELDS.has(f) ? toNumber(state[f]) : toText(state[f])]),
  );
}

let routeKey = 0;

export interface TunnelFormProps {
  /** Ohne `tunnel`: Anlegen; mit `tunnel`: Ändern (Standorte/Transfernetz fest). */
  tunnel?: VpnTunnelDto;
  sites: readonly SiteOption[];
  pools: readonly PoolOption[];
  createAction?: VpnAction<{ id: number }>;
  updateAction?: VpnAction<{ id: number; version: number }>;
  /** Vorbelegung Standort A (z. B. aus der Standortseite). */
  defaultSiteAId?: number;
}

export function TunnelForm({
  tunnel,
  sites,
  pools,
  createAction,
  updateAction,
  defaultSiteAId,
}: TunnelFormProps) {
  const t = useTranslations('vpn');
  const tc = useTranslations('common');
  const router = useRouter();

  const [name, setName] = useState(tunnel?.name ?? '');
  const [type, setType] = useState<VpnTunnelType>(tunnel?.type ?? 'wireguard');
  const [status, setStatus] = useState<VpnTunnelStatus>(tunnel?.status ?? 'planned');
  const [routing, setRouting] = useState<VpnRoutingMode>(tunnel?.routing ?? 'static');
  const [transit, setTransit] = useState(tunnel?.transit ?? false);
  const [mtu, setMtu] = useState(tunnel?.mtu ? String(tunnel.mtu) : '');
  const [secretLocation, setSecretLocation] = useState(tunnel?.secretLocation ?? '');
  const [notes, setNotes] = useState(tunnel?.notes ?? '');
  const [siteAId, setSiteAId] = useState(String(tunnel?.siteA.id ?? defaultSiteAId ?? ''));
  const [siteBId, setSiteBId] = useState(String(tunnel?.siteB.id ?? ''));
  const [transferMode, setTransferMode] = useState<'auto' | 'manual' | 'none'>('auto');
  const [poolId, setPoolId] = useState('');
  const [family, setFamily] = useState<'4' | '6'>('4');
  const [transferCidr, setTransferCidr] = useState('');
  const [endpoints, setEndpoints] = useState({
    a: tunnel ? endpointFromDto(tunnel.endpoints.a) : emptyEndpoint(),
    b: tunnel ? endpointFromDto(tunnel.endpoints.b) : emptyEndpoint(),
  });
  const [routes, setRoutes] = useState<RouteState[]>(
    tunnel?.routes.map((r) => ({
      key: ++routeKey,
      direction: r.direction,
      kind: r.kind,
      prefixId: r.prefix ? String(r.prefix.id) : '',
      cidr: r.kind === 'custom' ? r.cidr : '',
      metric: r.metric === null ? '' : String(r.metric),
      nat: r.nat,
    })) ?? [],
  );
  const [conflicts, setConflicts] = useState<VpnConflictDto[] | null>(null);
  const [overrideReason, setOverrideReason] = useState('');

  const setEndpoint = (side: 'a' | 'b', field: EndpointField, value: string) =>
    setEndpoints((prev) => ({ ...prev, [side]: { ...prev[side], [field]: value } }));
  const setRoute = (key: number, patch: Partial<RouteState>) =>
    setRoutes((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  function buildBase() {
    return {
      name: name.trim(),
      type,
      status,
      routing,
      transit,
      mtu: toNumber(mtu),
      secretLocation: toText(secretLocation),
      notes: toText(notes),
      endpoints: { a: endpointInput(endpoints.a), b: endpointInput(endpoints.b) },
      routes: routes.map((r) => ({
        direction: r.direction,
        kind: r.kind,
        prefixId: r.kind === 'site_prefix' ? toNumber(r.prefixId) : null,
        cidr: r.kind === 'custom' ? toText(r.cidr) : null,
        metric: toNumber(r.metric),
      })),
      ...(conflicts && overrideReason.trim()
        ? { overrideConflicts: { reason: overrideReason.trim() } }
        : {}),
    };
  }

  const fieldText = useFieldMessage();
  const {
    run,
    pending,
    error: problem,
  } = useServerAction<unknown, { id: number }>((tunnel ? updateAction : createAction)!, {
    silentErrors: true,
    successMessage: tunnel ? t('tunnel.saved') : t('tunnel.created'),
    onSuccess: (data) => {
      setConflicts(null);
      router.push(`/vpn/tunnels/${data.id}`);
      router.refresh();
    },
    onError: (error) => {
      if (error.code === 'vpn_overlap') {
        setConflicts((error.details?.conflicts as VpnConflictDto[] | undefined) ?? []);
      }
    },
  });

  function submit(event: React.FormEvent) {
    event.preventDefault();
    void (async () => {
      const base = buildBase();
      await (tunnel
        ? run({ id: tunnel.id, tunnel: { ...base, version: tunnel.version } })
        : run({
            ...base,
            siteAId: Number(siteAId),
            siteBId: Number(siteBId),
            transferNetwork:
              transferMode === 'auto'
                ? {
                    mode: 'auto',
                    family: Number(family),
                    ...(poolId ? { poolId: Number(poolId) } : {}),
                  }
                : transferMode === 'manual'
                  ? { mode: 'manual', cidr: transferCidr.trim() }
                  : { mode: 'none' },
          }));
    })();
  }

  const familyPools = pools.filter((p) => String(p.family) === family);

  return (
    <form className="flex flex-col gap-6" onSubmit={submit} data-testid="vpn-tunnel-form">
      <Card>
        <CardHeader>
          <CardTitle>{t('tunnel.details')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <Field label={t('columns.name')} id="vpn-name">
            <Input
              id="vpn-name"
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label={t('columns.type')} id="vpn-type">
            <NativeSelect
              id="vpn-type"
              className="w-full"
              value={type}
              onChange={(e) => setType(e.target.value as VpnTunnelType)}
            >
              {VPN_TUNNEL_TYPES.map((v) => (
                <NativeSelectOption key={v} value={v}>
                  {t(`type.${v}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label={t('tunnel.siteA')} id="vpn-site-a">
            <NativeSelect
              id="vpn-site-a"
              className="w-full"
              required
              disabled={Boolean(tunnel)}
              value={siteAId}
              onChange={(e) => setSiteAId(e.target.value)}
            >
              <NativeSelectOption value="">–</NativeSelectOption>
              {sites.map((s) => (
                <NativeSelectOption key={s.id} value={s.id}>
                  {s.code} – {s.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label={t('tunnel.siteB')} id="vpn-site-b">
            <NativeSelect
              id="vpn-site-b"
              className="w-full"
              required
              disabled={Boolean(tunnel)}
              value={siteBId}
              onChange={(e) => setSiteBId(e.target.value)}
            >
              <NativeSelectOption value="">–</NativeSelectOption>
              {sites.map((s) => (
                <NativeSelectOption key={s.id} value={s.id}>
                  {s.code} – {s.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label={t('columns.status')} id="vpn-status">
            <NativeSelect
              id="vpn-status"
              className="w-full"
              value={status}
              onChange={(e) => setStatus(e.target.value as VpnTunnelStatus)}
            >
              {VPN_TUNNEL_STATUSES.map((v) => (
                <NativeSelectOption key={v} value={v}>
                  {t(`status.${v}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label={t('columns.routing')} id="vpn-routing">
            <NativeSelect
              id="vpn-routing"
              className="w-full"
              value={routing}
              onChange={(e) => setRouting(e.target.value as VpnRoutingMode)}
            >
              {VPN_ROUTING_MODES.map((v) => (
                <NativeSelectOption key={v} value={v}>
                  {t(`routing.${v}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label={t('tunnel.mtu')} id="vpn-mtu">
            <Input
              id="vpn-mtu"
              type="number"
              min={576}
              max={9216}
              value={mtu}
              onChange={(e) => setMtu(e.target.value)}
            />
          </Field>
          <div className="flex items-center gap-3 pt-6">
            <Switch id="vpn-transit" checked={transit} onCheckedChange={setTransit} />
            <Label htmlFor="vpn-transit">{t('tunnel.transit')}</Label>
          </div>
          <Field
            label={t('tunnel.secretLocation')}
            id="vpn-secret"
            hint={t('tunnel.secretLocationHint')}
          >
            <Input
              id="vpn-secret"
              maxLength={255}
              value={secretLocation}
              onChange={(e) => setSecretLocation(e.target.value)}
            />
          </Field>
          <Field label={t('tunnel.notes')} id="vpn-notes">
            <Textarea id="vpn-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('transfer.title')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-3">
          {tunnel ? (
            <p className="text-sm text-muted-foreground md:col-span-3">
              <span className="font-mono">
                {tunnel.transferPrefix?.cidr ?? t('tunnel.noTransfer')}
              </span>
              {' · '}
              {t('transfer.fixedAfterCreate')}
            </p>
          ) : (
            <>
              <Field label={t('transfer.mode')} id="vpn-transfer-mode">
                <NativeSelect
                  id="vpn-transfer-mode"
                  className="w-full"
                  value={transferMode}
                  onChange={(e) => setTransferMode(e.target.value as typeof transferMode)}
                >
                  <NativeSelectOption value="auto">{t('transfer.auto')}</NativeSelectOption>
                  <NativeSelectOption value="manual">{t('transfer.manual')}</NativeSelectOption>
                  <NativeSelectOption value="none">{t('transfer.none')}</NativeSelectOption>
                </NativeSelect>
              </Field>
              {transferMode === 'auto' ? (
                <>
                  <Field label={t('transfer.family')} id="vpn-family">
                    <NativeSelect
                      id="vpn-family"
                      className="w-full"
                      value={family}
                      onChange={(e) => {
                        setFamily(e.target.value as '4' | '6');
                        setPoolId('');
                      }}
                    >
                      <NativeSelectOption value="4">IPv4</NativeSelectOption>
                      <NativeSelectOption value="6">IPv6</NativeSelectOption>
                    </NativeSelect>
                  </Field>
                  <Field label={t('transfer.pool')} id="vpn-pool">
                    <NativeSelect
                      id="vpn-pool"
                      className="w-full"
                      value={poolId}
                      onChange={(e) => setPoolId(e.target.value)}
                    >
                      <NativeSelectOption value="">{t('transfer.defaultPool')}</NativeSelectOption>
                      {familyPools.map((p) => (
                        <NativeSelectOption key={p.id} value={p.id}>
                          {p.name} ({p.cidr})
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Field>
                </>
              ) : null}
              {transferMode === 'manual' ? (
                <Field label={t('transfer.cidr')} id="vpn-transfer-cidr">
                  <CidrInput
                    id="vpn-transfer-cidr"
                    required
                    showSummary={false}
                    placeholder="10.255.0.0/31"
                    value={transferCidr}
                    onChange={setTransferCidr}
                  />
                </Field>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        {(['a', 'b'] as const).map((side) => (
          <Card key={side}>
            <CardHeader>
              <CardTitle>{t('endpoint.title', { side: side.toUpperCase() })}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2">
              {ENDPOINT_FIELDS.map((field) => (
                <Field
                  key={field}
                  id={`vpn-${side}-${field}`}
                  label={t(`endpoint.${field}`)}
                  hint={field === 'tunnelIp' ? t('endpoint.tunnelIpHint') : undefined}
                >
                  {field === 'tunnelIp' ? (
                    <IpInput
                      id={`vpn-${side}-${field}`}
                      value={endpoints[side][field]}
                      onChange={(value) => setEndpoint(side, field, value)}
                    />
                  ) : (
                    <Input
                      id={`vpn-${side}-${field}`}
                      type={NUMERIC_FIELDS.has(field) ? 'number' : 'text'}
                      className={field === 'publicKey' ? 'ip-text' : undefined}
                      value={endpoints[side][field]}
                      onChange={(e) => setEndpoint(side, field, e.target.value)}
                    />
                  )}
                </Field>
              ))}
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>{t('routes.title')}</CardTitle>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setRoutes((prev) => [
                ...prev,
                {
                  key: ++routeKey,
                  direction: 'a_to_b',
                  kind: 'custom',
                  prefixId: '',
                  cidr: '',
                  metric: '',
                  nat: false,
                },
              ])
            }
          >
            <Plus aria-hidden /> {t('routes.add')}
          </Button>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {routes.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('routes.empty')}</p>
          ) : null}
          {routes.map((route, index) => (
            <div
              key={route.key}
              className="grid items-end gap-3 rounded-lg border p-3 md:grid-cols-[2fr_1fr_1.5fr_1fr_auto]"
              data-testid="vpn-route-row"
            >
              <Field label={t('routes.direction')} id={`vpn-route-${index}-direction`}>
                <NativeSelect
                  id={`vpn-route-${index}-direction`}
                  className="w-full"
                  value={route.direction}
                  onChange={(e) =>
                    setRoute(route.key, { direction: e.target.value as VpnRouteDirection })
                  }
                >
                  {VPN_ROUTE_DIRECTIONS.map((v) => (
                    <NativeSelectOption key={v} value={v}>
                      {t(`direction.${v}`)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Field label={t('routes.kind')} id={`vpn-route-${index}-kind`}>
                <NativeSelect
                  id={`vpn-route-${index}-kind`}
                  className="w-full"
                  value={route.kind}
                  onChange={(e) => setRoute(route.key, { kind: e.target.value as VpnRouteKind })}
                >
                  {VPN_ROUTE_KINDS.map((v) => (
                    <NativeSelectOption key={v} value={v}>
                      {t(`routeKind.${v}`)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              {route.kind === 'custom' ? (
                <Field label={t('routes.cidr')} id={`vpn-route-${index}-cidr`}>
                  <CidrInput
                    id={`vpn-route-${index}-cidr`}
                    required
                    showSummary={false}
                    value={route.cidr}
                    onChange={(value) => setRoute(route.key, { cidr: value })}
                  />
                </Field>
              ) : (
                <Field label={t('routes.prefixId')} id={`vpn-route-${index}-prefix`}>
                  <Input
                    id={`vpn-route-${index}-prefix`}
                    type="number"
                    min={1}
                    required
                    value={route.prefixId}
                    onChange={(e) => setRoute(route.key, { prefixId: e.target.value })}
                  />
                </Field>
              )}
              <Field label={t('routes.metric')} id={`vpn-route-${index}-metric`}>
                <Input
                  id={`vpn-route-${index}-metric`}
                  type="number"
                  min={0}
                  value={route.metric}
                  onChange={(e) => setRoute(route.key, { metric: e.target.value })}
                />
              </Field>
              <div className="flex items-center gap-2">
                {route.nat ? (
                  <span className="text-xs text-muted-foreground">{t('routes.nat')}</span>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('routes.remove')}
                  onClick={() => setRoutes((prev) => prev.filter((r) => r.key !== route.key))}
                >
                  <Trash2 aria-hidden />
                </Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <FormRootError problem={problem} />
      {problem?.errors?.length ? (
        <ul className="list-disc pl-5 text-sm text-destructive" data-testid="vpn-field-errors">
          {problem.errors.map((issue) => (
            <li key={`${issue.path}-${issue.code}`}>
              {issue.path ? <code className="ip-text">{issue.path}</code> : null} {fieldText(issue)}
            </li>
          ))}
        </ul>
      ) : null}

      {conflicts ? (
        <Card className="border-destructive/50" data-testid="vpn-overlap">
          <CardHeader>
            <CardTitle>{t('overlap.title')}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">{t('overlap.description')}</p>
            <ConflictTable conflicts={conflicts} linkTunnels={false} />
            <Field label={t('overlap.reason')} id="vpn-override-reason">
              <Textarea
                id="vpn-override-reason"
                minLength={5}
                maxLength={500}
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
              />
            </Field>
          </CardContent>
        </Card>
      ) : null}

      <FormActions
        pending={pending}
        submitLabel={
          conflicts && overrideReason.trim().length >= 5
            ? t('overlap.override')
            : tc('actions.save')
        }
        onCancel={() => router.back()}
      />
    </form>
  );
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
