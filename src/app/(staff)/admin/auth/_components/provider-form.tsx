'use client';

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
import { Switch } from '@/components/ui/switch';
import type { EntraProviderDto } from '@/server/contracts/auth';
import { STAFF_ROLES } from '@/server/authz/roles';
import type { Role } from '@/server/contracts/enums';
import type { ProblemDetails } from '@/server/contracts/problem';
import { saveEntraProviderAction } from '../actions';

const toDateInput = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

export function ProviderForm({ provider }: { provider: EntraProviderDto }) {
  const t = useTranslations('adminAuth.provider');
  const tErrors = useTranslations('errors');
  const tRoles = useTranslations('users.roles');
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<ProblemDetails | null>(null);
  const [form, setForm] = useState({
    enabled: provider.enabled,
    tenantId: provider.tenantId ?? '',
    clientId: provider.clientId ?? '',
    clientSecret: '',
    secretExpiresAt: toDateInput(provider.secretExpiresAt),
    useAppRoles: provider.settings.useAppRoles,
    useGroups: provider.settings.useGroups,
    jitDefaultRole: provider.settings.jitDefaultRole ?? '',
    domainHints: provider.settings.domainHints.join(', '),
  });
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await withReauth(() =>
        saveEntraProviderAction({
          enabled: form.enabled,
          tenantId: form.tenantId.trim(),
          clientId: form.clientId.trim(),
          ...(form.clientSecret ? { clientSecret: form.clientSecret } : {}),
          secretExpiresAt: form.secretExpiresAt
            ? new Date(`${form.secretExpiresAt}T00:00:00.000Z`).toISOString()
            : null,
          settings: {
            useAppRoles: form.useAppRoles,
            useGroups: form.useGroups,
            jitDefaultRole: (form.jitDefaultRole || null) as Role | null,
            domainHints: form.domainHints
              .split(',')
              .map((d) => d.trim())
              .filter(Boolean),
          },
        }),
      );
      if (!result.ok) {
        setError(result.error);
        return;
      }
      set('clientSecret', '');
      toast.success(t('saved'));
      router.refresh();
    });
  }

  const fieldError = (path: string) =>
    error?.errors?.find((issue) => issue.path === path || issue.path.startsWith(`${path}.`));

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="flex flex-col gap-5" onSubmit={submit} data-testid="entra-provider-form">
          <div className="flex items-start gap-3">
            <Switch
              id="entra-enabled"
              checked={form.enabled}
              onCheckedChange={(value) => set('enabled', value)}
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor="entra-enabled">{t('enabled')}</Label>
              <p className="text-xs text-muted-foreground">{t('enabledHint')}</p>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="entra-tenant">{t('tenantId')}</Label>
              <Input
                id="entra-tenant"
                value={form.tenantId}
                onChange={(e) => set('tenantId', e.target.value)}
                placeholder="00000000-0000-0000-0000-000000000000"
                aria-invalid={!!fieldError('tenantId')}
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="entra-client">{t('clientId')}</Label>
              <Input
                id="entra-client"
                value={form.clientId}
                onChange={(e) => set('clientId', e.target.value)}
                placeholder="00000000-0000-0000-0000-000000000000"
                aria-invalid={!!fieldError('clientId')}
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="entra-secret">{t('clientSecret')}</Label>
              <Input
                id="entra-secret"
                type="password"
                autoComplete="new-password"
                value={form.clientSecret}
                onChange={(e) => set('clientSecret', e.target.value)}
                aria-invalid={!!fieldError('clientSecret')}
              />
              <p className="text-xs text-muted-foreground">
                {provider.hasClientSecret ? t('clientSecretKeep') : t('clientSecretMissing')}
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="entra-secret-expiry">{t('secretExpiresAt')}</Label>
              <Input
                id="entra-secret-expiry"
                type="date"
                value={form.secretExpiresAt}
                onChange={(e) => set('secretExpiresAt', e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="entra-redirect">{t('redirectUri')}</Label>
            <Input
              id="entra-redirect"
              value={provider.redirectUri}
              readOnly
              className="font-mono"
            />
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <Switch
                id="entra-app-roles"
                checked={form.useAppRoles}
                onCheckedChange={(value) => set('useAppRoles', value)}
              />
              <Label htmlFor="entra-app-roles">{t('useAppRoles')}</Label>
            </div>
            <div className="flex items-start gap-3">
              <Switch
                id="entra-groups"
                checked={form.useGroups}
                onCheckedChange={(value) => set('useGroups', value)}
              />
              <div className="flex flex-col gap-1">
                <Label htmlFor="entra-groups">{t('useGroups')}</Label>
                <p className="text-xs text-muted-foreground">{t('useGroupsHint')}</p>
              </div>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="entra-jit">{t('jitDefaultRole')}</Label>
              <NativeSelect
                id="entra-jit"
                value={form.jitDefaultRole}
                onChange={(e) => set('jitDefaultRole', e.target.value)}
              >
                <NativeSelectOption value="">{t('jitNone')}</NativeSelectOption>
                {STAFF_ROLES.map((role) => (
                  <NativeSelectOption key={role} value={role}>
                    {tRoles(role)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="entra-domains">{t('domainHints')}</Label>
              <Input
                id="entra-domains"
                value={form.domainHints}
                onChange={(e) => set('domainHints', e.target.value)}
              />
              <p className="text-xs text-muted-foreground">{t('domainHintsHint')}</p>
            </div>
          </div>

          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {tErrors(error.code)}
              {error.errors?.length
                ? ` (${error.errors.map((issue) => issue.path).join(', ')})`
                : null}
            </p>
          ) : null}

          <div>
            <Button type="submit" disabled={pending}>
              {t('save')}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
