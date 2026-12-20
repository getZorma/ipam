'use client';

import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useServerAction } from '@/components/common/use-server-action';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { SystemSettingsDto } from '@/server/contracts/system';
import { sendTestMailAction, updateAuthPolicyAction } from './actions';

export function SettingsView({ settings }: { settings: SystemSettingsDto }) {
  const t = useTranslations('system.settings');
  const [require2fa, setRequire2fa] = useState(settings.authPolicy.requireStaff2fa);
  const [to, setTo] = useState('');
  const [mailResult, setMailResult] = useState<{ ok: boolean; error?: string } | null>(null);

  const policy = useServerAction(updateAuthPolicyAction, {
    successMessage: t('saved'),
    onError: () => setRequire2fa(settings.authPolicy.requireStaff2fa),
  });
  const mail = useServerAction(sendTestMailAction, {
    successMessage: false,
    onSuccess: setMailResult,
  });

  const retention =
    settings.auditRetentionDays > 0
      ? t('retentionDays', { days: settings.auditRetentionDays })
      : t('retentionForever');

  async function sendTest(event: FormEvent) {
    event.preventDefault();
    setMailResult(null);
    await mail.run({ to });
  }

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <section aria-labelledby="general-title" className="flex flex-col gap-2">
        <h2 id="general-title" className="text-lg font-semibold">
          {t('general')}
        </h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">{t('baseUrl')}</dt>
          <dd className="font-mono">{settings.baseUrl}</dd>
          <dt className="text-muted-foreground">{t('version')}</dt>
          <dd className="font-mono">{settings.version}</dd>
          <dt className="text-muted-foreground">{t('schemaVersion')}</dt>
          <dd className="font-mono">{settings.schemaVersion ?? '–'}</dd>
          <dt className="text-muted-foreground">{t('retention')}</dt>
          <dd>{retention}</dd>
        </dl>
      </section>

      <section aria-labelledby="policy-title" className="flex flex-col gap-3">
        <h2 id="policy-title" className="text-lg font-semibold">
          {t('policy')}
        </h2>
        <div className="flex items-start gap-3">
          <Switch
            id="require-2fa"
            checked={require2fa}
            disabled={policy.pending}
            onCheckedChange={(checked) => {
              setRequire2fa(checked);
              void policy.run({ authPolicy: { requireStaff2fa: checked } });
            }}
          />
          <div className="flex flex-col gap-1">
            <Label htmlFor="require-2fa">{t('require2fa')}</Label>
            <p className="text-xs text-muted-foreground">{t('require2faHint')}</p>
          </div>
        </div>
      </section>

      <section aria-labelledby="smtp-title" className="flex flex-col gap-3">
        <h2 id="smtp-title" className="text-lg font-semibold">
          {t('smtp')}
        </h2>
        {settings.smtp.configured ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">{t('smtpHost')}</dt>
            <dd className="font-mono">
              {settings.smtp.host}:{settings.smtp.port}
            </dd>
            <dt className="text-muted-foreground">{t('smtpSecurity')}</dt>
            <dd>{t(`security.${settings.smtp.security}`)}</dd>
            <dt className="text-muted-foreground">{t('smtpFrom')}</dt>
            <dd>{settings.smtp.from ?? '–'}</dd>
          </dl>
        ) : (
          <p className="text-sm text-muted-foreground">{t('smtpNotConfigured')}</p>
        )}
        {settings.smtp.configured ? (
          <form className="flex flex-col gap-2" onSubmit={sendTest}>
            <Label htmlFor="test-mail-to">{t('testMailTo')}</Label>
            <div className="flex gap-2">
              <Input
                id="test-mail-to"
                type="email"
                required
                value={to}
                onChange={(event) => setTo(event.target.value)}
              />
              <Button type="submit" variant="outline" disabled={mail.pending}>
                {t('testMailSend')}
              </Button>
            </div>
            {mailResult ? (
              <Alert variant={mailResult.ok ? 'default' : 'destructive'} role="status">
                <AlertDescription>
                  {mailResult.ok
                    ? t('testMailOk')
                    : t('testMailFailed', { error: mailResult.error ?? '' })}
                </AlertDescription>
              </Alert>
            ) : null}
          </form>
        ) : null}
      </section>
    </div>
  );
}
