'use client';

import { AlertTriangle, KeyRound, Lock, Minus, Pencil, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { GATEWAY_ROLES, type GatewayRole } from '@/server/contracts/enums';
import type { EditNetworkPreviewDto, GatewayConflict } from '@/server/contracts/networks';

const FIELD_KEYS = [
  'name',
  'description',
  'siteId',
  'vlanId',
  'status',
  'internalNote',
  'dnsDomain',
  'dnsServers',
  'dhcpMode',
  'dhcpNote',
  'dhcpRanges',
] as const;

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '–';
  if (Array.isArray(value)) return value.length === 0 ? '–' : value.map(formatValue).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

type GatewayChange = EditNetworkPreviewDto['gateways'][number];

const GATEWAY_ATTRIBUTES = [
  'role',
  'groupNo',
  'priority',
  'device',
  'isDefaultRoute',
  'note',
] as const;
type GatewayAttribute = (typeof GATEWAY_ATTRIBUTES)[number];

const isGatewayRole = (value: unknown): value is GatewayRole =>
  typeof value === 'string' && (GATEWAY_ROLES as readonly string[]).includes(value);

interface ConflictListProps {
  conflicts: readonly GatewayConflict[];
  /** Adressen, deren Übernahme bestätigt wurde. */
  confirmed: ReadonlySet<string>;
  onToggle?: (address: string, on: boolean) => void;
}

/** Konfliktliste der Prüfseite; auflösbare Konflikte brauchen eine ausdrückliche Bestätigung. */
export function ConflictList({ conflicts, confirmed, onToggle }: ConflictListProps) {
  const t = useTranslations('networks');
  if (conflicts.length === 0) return null;
  return (
    <Alert variant="destructive" data-testid="conflict-list">
      <AlertTriangle aria-hidden />
      <AlertTitle>{t('review.conflicts')}</AlertTitle>
      <AlertDescription>
        <ul className="mt-2 grid gap-2">
          {conflicts.map((conflict) => {
            const takeover = conflict.code === 'occupied' && conflict.resolvable;
            const id = `takeover-${conflict.address}`;
            return (
              <li key={`${conflict.address}-${conflict.code}`} className="grid gap-1">
                <span>
                  <span className="ip-text font-medium">{conflict.address}</span>
                  {' – '}
                  {t(`conflict.${conflict.code}`)}
                  {conflict.existing
                    ? ` (${conflict.existing.status}${
                        conflict.existing.hostname ? `, ${conflict.existing.hostname}` : ''
                      })`
                    : ''}
                </span>
                {takeover ? (
                  <span className="flex items-center gap-2">
                    <Checkbox
                      id={id}
                      checked={confirmed.has(conflict.address)}
                      onCheckedChange={(checked) => onToggle?.(conflict.address, checked === true)}
                    />
                    <Label htmlFor={id} className="text-foreground">
                      {t('review.takeover', { address: conflict.address })}
                    </Label>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

interface NetworkDiffProps {
  preview: EditNetworkPreviewDto;
  confirmed: ReadonlySet<string>;
  onToggleTakeover?: (address: string, on: boolean) => void;
}

/** Differenz der Prüfseite: Felder, Gateways (farblich hervorgehoben), DNS/DHCP, Konflikte. */
export function NetworkDiff({ preview, confirmed, onToggleTakeover }: NetworkDiffProps) {
  const t = useTranslations('networks');
  const tCommon = useTranslations('common');
  const nothing =
    preview.fields.length === 0 &&
    preview.gateways.length === 0 &&
    !preview.dhcpRangesChanged &&
    !preview.dnsChanged;

  const fieldLabel = (field: string) =>
    (FIELD_KEYS as readonly string[]).includes(field)
      ? t(`diff.fields.${field as (typeof FIELD_KEYS)[number]}`)
      : field;

  // Gateway-Zeilen in der Sprache der Oberfläche statt mit Feldnamen des Vertrags.
  const attributeLabel: Record<GatewayAttribute, string> = {
    role: t('gateways.role'),
    groupNo: t('gateways.group'),
    priority: t('gateways.priority'),
    device: t('gateways.device'),
    isDefaultRoute: t('gateways.defaultRoute'),
    note: t('gateways.note'),
  };
  const attributeValue = (key: GatewayAttribute, value: unknown): string => {
    if (key === 'role' && isGatewayRole(value)) return t(`gatewayRole.${value}`);
    if (typeof value === 'boolean') return value ? tCommon('yes') : tCommon('no');
    return formatValue(value);
  };
  const describeGateway = (change: GatewayChange): string => {
    const source = (change.after ?? change.before ?? {}) as Record<string, unknown>;
    const parts = [attributeValue('role', source.role)];
    if (source.groupNo !== null && source.groupNo !== undefined) {
      parts.push(`${attributeLabel.groupNo} ${String(source.groupNo)}`);
    }
    if (source.priority !== null && source.priority !== undefined) {
      parts.push(`${attributeLabel.priority} ${String(source.priority)}`);
    }
    return parts.filter((part) => part !== '–').join(' · ');
  };
  const changedAttributes = (change: GatewayChange): string[] => {
    const before = (change.before ?? {}) as Record<string, unknown>;
    const after = (change.after ?? {}) as Record<string, unknown>;
    return GATEWAY_ATTRIBUTES.filter((key) => (before[key] ?? null) !== (after[key] ?? null)).map(
      (key) =>
        `${attributeLabel[key]}: ${attributeValue(key, before[key])} → ${attributeValue(key, after[key])}`,
    );
  };

  return (
    <div className="grid gap-4" data-testid="network-diff">
      {nothing ? <p className="text-sm text-muted-foreground">{t('diff.nothing')}</p> : null}

      {preview.fields.length > 0 ? (
        <section aria-labelledby="diff-fields" className="grid gap-2">
          <h3 id="diff-fields" className="text-sm font-medium">
            {t('diff.fieldsTitle')}
          </h3>
          <ul className="grid gap-1 text-sm">
            {preview.fields.map((change) => (
              <li key={change.field} className="flex flex-wrap items-baseline gap-2">
                <span className="text-muted-foreground">{fieldLabel(change.field)}:</span>
                <span className="line-through decoration-red-500/60">
                  {formatValue(change.before)}
                </span>
                <span aria-hidden>→</span>
                <span className="font-medium">{formatValue(change.after)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {preview.dnsChanged || preview.dhcpRangesChanged ? (
        <ul className="flex flex-wrap gap-2 text-sm">
          {preview.dnsChanged ? (
            <li>
              <Badge variant="secondary">{t('diff.dnsChanged')}</Badge>
            </li>
          ) : null}
          {preview.dhcpRangesChanged ? (
            <li>
              <Badge variant="secondary">{t('diff.dhcpChanged')}</Badge>
            </li>
          ) : null}
        </ul>
      ) : null}

      {preview.gateways.length > 0 ? (
        <section aria-labelledby="diff-gateways" className="grid gap-2">
          <h3 id="diff-gateways" className="flex items-center gap-1.5 text-sm font-medium">
            <Lock className="size-3.5" aria-hidden /> {t('diff.gatewaysTitle')}
          </h3>
          <ul className="grid gap-1.5" data-testid="diff-gateways">
            {preview.gateways.map((change) => (
              <li
                key={`${change.change}-${change.address}`}
                data-change={change.change}
                className={cn(
                  'flex flex-wrap items-center gap-2 rounded-md border px-3 py-1.5 text-sm',
                  change.change === 'added' && 'border-emerald-500/40 bg-emerald-500/10',
                  change.change === 'removed' && 'border-red-500/40 bg-red-500/10',
                  change.change === 'modified' && 'border-amber-500/40 bg-amber-500/10',
                )}
              >
                {change.change === 'added' ? (
                  <Plus className="size-3.5" aria-hidden />
                ) : change.change === 'removed' ? (
                  <Minus className="size-3.5" aria-hidden />
                ) : (
                  <Pencil className="size-3.5" aria-hidden />
                )}
                <span className="ip-text font-medium">{change.address}</span>
                <span className="text-muted-foreground">{t(`diff.gateway.${change.change}`)}</span>
                <span>{describeGateway(change)}</span>
                {change.change === 'modified' ? (
                  <span className="text-xs text-muted-foreground">
                    {changedAttributes(change).join('; ')}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <ConflictList
        conflicts={preview.conflicts}
        confirmed={confirmed}
        onToggle={onToggleTakeover}
      />

      {preview.warnings.length > 0 ? (
        <Alert>
          <AlertTriangle aria-hidden />
          <AlertTitle>{t('review.warnings')}</AlertTitle>
          <AlertDescription>
            <ul className="mt-1 list-disc pl-4">
              {preview.warnings.map((warning) => (
                <li key={warning}>
                  {t.has(`warning.${warning}` as never)
                    ? t(`warning.${warning}` as never)
                    : warning}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      {preview.requiresReauth ? (
        <Alert>
          <KeyRound aria-hidden />
          <AlertTitle>{t('review.reauthTitle')}</AlertTitle>
          <AlertDescription>{t('review.reauthText')}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
