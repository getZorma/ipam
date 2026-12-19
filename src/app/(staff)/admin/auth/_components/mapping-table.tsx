'use client';

import { Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { withReauth } from '@/components/layout/slots/reauth-client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ROLE_DEFINITIONS } from '@/server/authz/roles';
import type { EntraMappingDto, EntraMappingInput } from '@/server/contracts/auth';
import type { CustomerCustomerDto } from '@/server/contracts/customers';
import {
  ENTRA_CLAIM_TYPES,
  ROLES,
  type EntraClaimType,
  type Role,
  type ScopeType,
} from '@/server/contracts/enums';
import type { ProblemDetails } from '@/server/contracts/problem';
import type { SiteRef } from '@/server/contracts/sites';
import { createEntraMappingAction, deleteEntraMappingAction } from '../actions';

interface Props {
  mappings: EntraMappingDto[];
  /** `null` = Auswahlliste nicht verfügbar → ID-Eingabe. */
  sites: SiteRef[] | null;
  customers: CustomerCustomerDto[] | null;
}

export function MappingTable({ mappings, sites, customers }: Props) {
  const t = useTranslations('adminAuth.mappings');
  const tRoles = useTranslations('users.roles');
  const tScopes = useTranslations('users.scopes');
  const tErrors = useTranslations('errors');
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<ProblemDetails | null>(null);
  const [claimType, setClaimType] = useState<EntraClaimType>('app_role');
  const [claimValue, setClaimValue] = useState('');
  const [role, setRole] = useState<Role>('readonly');
  const [scopeType, setScopeType] = useState<ScopeType>('global');
  const [scopeId, setScopeId] = useState('');

  const allowedScopes = ROLE_DEFINITIONS[role].scopeTypes;

  function scopeInput(): EntraMappingInput['scope'] | null {
    if (scopeType === 'global') return { type: 'global' };
    const id = Number(scopeId);
    if (!Number.isInteger(id) || id < 1) return null;
    return scopeType === 'site'
      ? { type: 'site', siteId: id }
      : { type: 'customer', customerId: id };
  }

  function add(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const scope = scopeInput();
    if (!scope) return;
    startTransition(async () => {
      const result = await withReauth(() =>
        createEntraMappingAction({ claimType, claimValue: claimValue.trim(), role, scope }),
      );
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setClaimValue('');
      toast.success(t('added'));
      router.refresh();
    });
  }

  function remove(mapping: EntraMappingDto) {
    if (!window.confirm(t('confirmRemove', { value: mapping.claimValue }))) return;
    startTransition(async () => {
      const result = await withReauth(() => deleteEntraMappingAction({ id: mapping.id }));
      if (!result.ok) {
        toast.error(tErrors(result.error.code));
        return;
      }
      toast.success(t('removed'));
      router.refresh();
    });
  }

  const scopeText = (mapping: EntraMappingDto) =>
    mapping.scope.type === 'global'
      ? tScopes('global')
      : `${tScopes(mapping.scope.type)}: ${
          mapping.scopeLabel ??
          `#${mapping.scope.type === 'site' ? mapping.scope.siteId : mapping.scope.customerId}`
        }`;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <Table data-testid="entra-mappings">
          <TableHeader>
            <TableRow>
              <TableHead>{t('claimType')}</TableHead>
              <TableHead>{t('claimValue')}</TableHead>
              <TableHead>{t('role')}</TableHead>
              <TableHead>{t('scope')}</TableHead>
              <TableHead className="w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {mappings.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="text-muted-foreground">
                  {t('empty')}
                </TableCell>
              </TableRow>
            ) : (
              mappings.map((mapping) => (
                <TableRow key={mapping.id}>
                  <TableCell>{t(`claimTypes.${mapping.claimType}`)}</TableCell>
                  <TableCell className="font-mono">{mapping.claimValue}</TableCell>
                  <TableCell>{tRoles(mapping.role)}</TableCell>
                  <TableCell>{scopeText(mapping)}</TableCell>
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => remove(mapping)}
                      disabled={pending}
                      aria-label={t('remove')}
                    >
                      <Trash2 />
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>

        <form className="grid items-end gap-3 sm:grid-cols-6" onSubmit={add}>
          <div className="flex flex-col gap-1.5 sm:col-span-1">
            <Label htmlFor="map-claim-type">{t('claimType')}</Label>
            <NativeSelect
              id="map-claim-type"
              value={claimType}
              onChange={(e) => setClaimType(e.target.value as EntraClaimType)}
            >
              {ENTRA_CLAIM_TYPES.map((type) => (
                <NativeSelectOption key={type} value={type}>
                  {t(`claimTypes.${type}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label htmlFor="map-claim-value">{t('claimValue')}</Label>
            <Input
              id="map-claim-value"
              value={claimValue}
              onChange={(e) => setClaimValue(e.target.value)}
              placeholder={t('claimValuePlaceholder')}
              required
              maxLength={128}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="map-role">{t('role')}</Label>
            <NativeSelect
              id="map-role"
              value={role}
              onChange={(e) => {
                const next = e.target.value as Role;
                setRole(next);
                if (!ROLE_DEFINITIONS[next].scopeTypes.includes(scopeType)) {
                  setScopeType(ROLE_DEFINITIONS[next].scopeTypes[0]!);
                  setScopeId('');
                }
              }}
            >
              {ROLES.map((r) => (
                <NativeSelectOption key={r} value={r}>
                  {tRoles(r)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="map-scope">{t('scope')}</Label>
            <NativeSelect
              id="map-scope"
              value={scopeType}
              onChange={(e) => {
                setScopeType(e.target.value as ScopeType);
                setScopeId('');
              }}
            >
              {allowedScopes.map((s) => (
                <NativeSelectOption key={s} value={s}>
                  {tScopes(s)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div className="flex flex-col gap-1.5">
            {scopeType === 'global' ? null : (
              <>
                <Label htmlFor="map-scope-id">
                  {t(scopeType === 'site' ? 'site' : 'customer')}
                </Label>
                {(scopeType === 'site' ? sites : customers) ? (
                  <NativeSelect
                    id="map-scope-id"
                    value={scopeId}
                    onChange={(e) => setScopeId(e.target.value)}
                    required
                  >
                    <NativeSelectOption value="">
                      {t(scopeType === 'site' ? 'selectSite' : 'selectCustomer')}
                    </NativeSelectOption>
                    {scopeType === 'site'
                      ? sites!.map((s) => (
                          <NativeSelectOption key={s.id} value={String(s.id)}>
                            {s.code} – {s.name}
                          </NativeSelectOption>
                        ))
                      : customers!.map((c) => (
                          <NativeSelectOption key={c.id} value={String(c.id)}>
                            {c.customerNo} – {c.name}
                          </NativeSelectOption>
                        ))}
                  </NativeSelect>
                ) : (
                  <Input
                    id="map-scope-id"
                    inputMode="numeric"
                    placeholder={t('scopeId')}
                    value={scopeId}
                    onChange={(e) => setScopeId(e.target.value)}
                    required
                  />
                )}
              </>
            )}
          </div>
          <div className="sm:col-span-6">
            {error ? (
              <p className="mb-2 text-sm text-destructive" role="alert">
                {tErrors(error.code)}
              </p>
            ) : null}
            <Button type="submit" disabled={pending}>
              {t('add')}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
