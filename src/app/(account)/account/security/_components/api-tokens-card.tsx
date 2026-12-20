'use client';

import { Copy, Trash2 } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormRootError } from '@/components/common/form';
import { useServerAction } from '@/components/common/use-server-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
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
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { API_TOKEN_MAX_DAYS, type ApiTokenDto } from '@/server/contracts/auth';
import { createApiTokenAction, revokeApiTokenAction } from '../actions';
import { TextField, useIssueText } from './form-bits';

export interface ScopeOption {
  permission: string;
  label: string;
}

function tokenState(token: ApiTokenDto, now: number): 'active' | 'revoked' | 'expired' {
  if (token.revokedAt) return 'revoked';
  return new Date(token.expiresAt).getTime() <= now ? 'expired' : 'active';
}

export function ApiTokensCard({
  tokens,
  scopeOptions,
  now,
}: {
  tokens: ApiTokenDto[];
  scopeOptions: ScopeOption[];
  /** Zeitpunkt der Seitenerzeugung (Status „abgelaufen“ ohne Date.now im Render). */
  now: number;
}) {
  const t = useTranslations('account.security.tokens');
  const format = useFormatter();
  const issueText = useIssueText();
  const [name, setName] = useState('');
  const [days, setDays] = useState('90');
  const [readOnly, setReadOnly] = useState(false);
  const [scopes, setScopes] = useState<string[]>([]);
  const [created, setCreated] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiTokenDto | null>(null);

  const create = useServerAction(createApiTokenAction, {
    successMessage: false,
    silentErrors: true,
    refreshOnSuccess: true,
    onSuccess: (data) => {
      setCreated(data.token);
      setName('');
      setScopes([]);
      setReadOnly(false);
    },
  });
  const revoke = useServerAction(revokeApiTokenAction, {
    successMessage: t('revoked'),
    refreshOnSuccess: true,
  });
  const date = (iso: string | null) =>
    iso ? format.dateTime(new Date(iso), { dateStyle: 'medium' }) : t('never');
  const scopeError = issueText(create.error, 'scopes');
  const nameError = issueText(create.error, 'name');

  return (
    <Card id="api-tokens">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {tokens.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <Table data-testid="api-tokens">
            <TableHeader>
              <TableRow>
                <TableHead>{t('name')}</TableHead>
                <TableHead>{t('prefix')}</TableHead>
                <TableHead>{t('scopes')}</TableHead>
                <TableHead>{t('expiresAt')}</TableHead>
                <TableHead>{t('lastUsed')}</TableHead>
                <TableHead className="w-12" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {tokens.map((token) => {
                const state = tokenState(token, now);
                return (
                  <TableRow key={token.id}>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2">
                        <span>{token.name}</span>
                        <Badge variant={state === 'active' ? 'default' : 'secondary'}>
                          {t(`status.${state}`)}
                        </Badge>
                        {token.readOnly ? <Badge variant="outline">{t('readOnly')}</Badge> : null}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{token.prefix}</TableCell>
                    <TableCell className="max-w-xs text-xs">
                      {token.scopes.length ? token.scopes.join(', ') : t('allScopes')}
                    </TableCell>
                    <TableCell>{date(token.expiresAt)}</TableCell>
                    <TableCell>
                      {date(token.lastUsedAt)}
                      {token.lastUsedIp ? (
                        <span className="block text-xs text-muted-foreground">
                          {token.lastUsedIp}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {state === 'active' ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('revoke')}
                          onClick={() => setRevoking(token)}
                        >
                          <Trash2 />
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}

        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void create.run({
              name: name.trim(),
              scopes,
              readOnly,
              expiresInDays: Math.min(API_TOKEN_MAX_DAYS, Math.max(1, Number(days) || 90)),
            });
          }}
        >
          <div className="grid gap-4 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
            <TextField
              id="token-name"
              label={t('name')}
              value={name}
              onChange={(e) => setName(e.target.value)}
              error={nameError}
              required
              maxLength={100}
            />
            <TextField
              id="token-days"
              type="number"
              min={1}
              max={API_TOKEN_MAX_DAYS}
              label={t('expiresInDays')}
              value={days}
              onChange={(e) => setDays(e.target.value)}
            />
            <div className="flex items-center gap-2 pb-2">
              <Switch id="token-readonly" checked={readOnly} onCheckedChange={setReadOnly} />
              <Label htmlFor="token-readonly">{t('readOnly')}</Label>
            </div>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('scopes')}</legend>
            <p className="text-xs text-muted-foreground">{t('scopesHint')}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {scopeOptions.map((option) => {
                const id = `scope-${option.permission}`;
                return (
                  <div key={option.permission} className="flex items-start gap-2">
                    <Checkbox
                      id={id}
                      checked={scopes.includes(option.permission)}
                      onCheckedChange={(checked) =>
                        setScopes((current) =>
                          checked
                            ? [...current, option.permission]
                            : current.filter((s) => s !== option.permission),
                        )
                      }
                    />
                    <Label htmlFor={id} className="flex flex-col items-start gap-0 font-normal">
                      <span className="font-mono text-xs">{option.permission}</span>
                      <span className="text-xs text-muted-foreground">{option.label}</span>
                    </Label>
                  </div>
                );
              })}
            </div>
            {scopeError ? <p className="text-sm text-destructive">{scopeError}</p> : null}
          </fieldset>
          {!scopeError && !nameError ? <FormRootError problem={create.error} /> : null}
          <div>
            <Button type="submit" disabled={create.pending || !name.trim()}>
              {t('create')}
            </Button>
          </div>
        </form>
      </CardContent>

      <Dialog open={created !== null} onOpenChange={(open) => (open ? null : setCreated(null))}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('createdTitle')}</DialogTitle>
            <DialogDescription>{t('createdHint')}</DialogDescription>
          </DialogHeader>
          <Input
            readOnly
            value={created ?? ''}
            className="font-mono text-xs"
            data-testid="api-token-plaintext"
            onFocus={(e) => e.currentTarget.select()}
          />
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                if (created) void navigator.clipboard?.writeText(created);
                toast.success(t('createdTitle'));
              }}
            >
              <Copy data-icon="inline-start" aria-hidden />
              Copy
            </Button>
            <Button onClick={() => setCreated(null)}>OK</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => (open ? null : setRevoking(null))}
        destructive
        title={t('revoke')}
        description={revoking ? t('revokeConfirm', { name: revoking.name }) : null}
        confirmLabel={t('revoke')}
        onConfirm={async () => {
          if (!revoking) return;
          const result = await revoke.run({ id: revoking.id });
          if (!result.ok) throw new Error(result.error.code);
        }}
      />
    </Card>
  );
}
