'use client';

import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormRootError } from '@/components/common/form';
import { useServerAction } from '@/components/common/use-server-action';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { TotpStatusDto } from '@/server/contracts/auth';
import {
  beginTotpSetupAction,
  confirmTotpSetupAction,
  disableTotpAction,
  regenerateRecoveryCodesAction,
} from '../actions';
import { TextField, useIssueText } from './form-bits';
import { RecoveryCodes } from './recovery-codes';

export function TotpCard({ status, highlight }: { status: TotpStatusDto; highlight: boolean }) {
  const t = useTranslations('account.security.totp');
  const format = useFormatter();
  const router = useRouter();
  const issueText = useIssueText();
  const [setup, setSetup] = useState<{ qrDataUrl: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);

  const begin = useServerAction(beginTotpSetupAction, {
    successMessage: false,
    onSuccess: (data) => setSetup({ qrDataUrl: data.qrDataUrl, secret: data.secret }),
  });
  const confirm = useServerAction(confirmTotpSetupAction, {
    successMessage: t('activated'),
    silentErrors: true,
    onSuccess: (data) => {
      setSetup(null);
      setCode('');
      setCodes(data.recoveryCodes);
    },
  });
  const regenerate = useServerAction(regenerateRecoveryCodesAction, {
    successMessage: false,
    onSuccess: (data) => setCodes(data.recoveryCodes),
  });
  const disable = useServerAction(disableTotpAction, {
    successMessage: t('disabledToast'),
    refreshOnSuccess: true,
  });

  const finish = () => {
    setCodes(null);
    router.refresh();
  };
  const codeError = issueText(confirm.error, 'code');

  return (
    <Card id="totp">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {status.enabled ? (
            <ShieldCheck className="size-5 text-primary" aria-hidden />
          ) : (
            <ShieldAlert className="size-5 text-muted-foreground" aria-hidden />
          )}
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="totp-status">
          <Badge variant={status.enabled ? 'default' : 'secondary'}>
            {status.enabled && status.confirmedAt
              ? t('enabled', {
                  date: format.dateTime(new Date(status.confirmedAt), { dateStyle: 'medium' }),
                })
              : t('disabled')}
          </Badge>
          {status.required ? <Badge variant="outline">{t('required')}</Badge> : null}
          {status.enabled ? (
            <span className="text-muted-foreground">
              {t('recoveryLeft', { count: status.recoveryCodesLeft })}
            </span>
          ) : null}
        </div>

        {highlight && status.required && !status.enabled ? (
          <Alert variant="destructive">
            <AlertDescription>{t('requiredSetup')}</AlertDescription>
          </Alert>
        ) : null}

        {codes ? <RecoveryCodes codes={codes} onDone={finish} /> : null}

        {!status.enabled && !setup && !codes ? (
          <div>
            <Button onClick={() => void begin.run({})} disabled={begin.pending}>
              {t('setup')}
            </Button>
          </div>
        ) : null}

        {setup ? (
          <form
            className="flex flex-col gap-4 sm:flex-row sm:items-start"
            onSubmit={(event) => {
              event.preventDefault();
              void confirm.run({ code: code.trim() });
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- Data-URL, kein Bild-Optimizer nötig */}
            <img
              src={setup.qrDataUrl}
              alt=""
              width={176}
              height={176}
              className="rounded-md border bg-white p-1"
            />
            <div className="flex flex-1 flex-col gap-3">
              <p className="text-sm text-muted-foreground">{t('scan')}</p>
              <p className="text-sm">
                <span className="text-muted-foreground">{t('secret')}: </span>
                <code className="font-mono break-all" data-testid="totp-secret">
                  {setup.secret}
                </code>
              </p>
              <TextField
                id="totp-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                label={t('code')}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                error={codeError}
                required
              />
              {!codeError ? <FormRootError problem={confirm.error} /> : null}
              <div>
                <Button type="submit" disabled={confirm.pending || code.length !== 6}>
                  {t('confirm')}
                </Button>
              </div>
            </div>
          </form>
        ) : null}

        {status.enabled && !codes ? (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => setConfirmRegenerate(true)}
              disabled={regenerate.pending}
            >
              {t('regenerate')}
            </Button>
            {!status.required ? (
              <Button
                variant="destructive"
                onClick={() => setConfirmDisable(true)}
                disabled={disable.pending}
              >
                {t('disable')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </CardContent>

      <ConfirmDialog
        open={confirmRegenerate}
        onOpenChange={setConfirmRegenerate}
        title={t('regenerate')}
        description={t('regenerateConfirm')}
        confirmLabel={t('regenerate')}
        onConfirm={async () => {
          const result = await regenerate.run({});
          if (!result.ok) throw new Error(result.error.code);
        }}
      />
      <ConfirmDialog
        open={confirmDisable}
        onOpenChange={setConfirmDisable}
        destructive
        title={t('disable')}
        description={t('disableConfirm')}
        confirmLabel={t('disable')}
        onConfirm={async () => {
          const result = await disable.run({});
          if (!result.ok) throw new Error(result.error.code);
        }}
      />
    </Card>
  );
}
