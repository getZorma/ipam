'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { useServerAction } from '@/components/common/use-server-action';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { AccountSecurityDto } from '@/server/contracts/auth';
import { prepareEntraLinkAction, unlinkEntraAction } from '../actions';

const KNOWN_ERRORS = [
  'reauth_required',
  'link_identity_in_use',
  'link_already_linked',
  'link_session_mismatch',
  'reauth_stale',
  'reauth_identity_mismatch',
  'reauth_no_session',
] as const;

export function IdentitiesCard({
  identities,
  entraAvailable,
  hasPassword,
  entraError,
  justLinked,
}: {
  identities: AccountSecurityDto['identities'];
  entraAvailable: boolean;
  hasPassword: boolean;
  entraError: string | null;
  justLinked: boolean;
}) {
  const t = useTranslations('account.security.identities');
  const format = useFormatter();
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const entra = identities.find((identity) => identity.provider === 'entra');
  const link = useServerAction(prepareEntraLinkAction, {
    successMessage: false,
    onSuccess: (data) => window.location.assign(data.url),
  });
  const unlink = useServerAction(unlinkEntraAction, {
    successMessage: t('unlinked'),
    refreshOnSuccess: true,
  });

  if (!entra && !entraAvailable) return null;
  const errorKey = (KNOWN_ERRORS as readonly string[]).includes(entraError ?? '')
    ? (entraError as (typeof KNOWN_ERRORS)[number])
    : entraError
      ? 'generic'
      : null;

  return (
    <Card id="identities">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {errorKey ? (
          <Alert variant="destructive">
            <AlertDescription>{t(`errors.${errorKey}`)}</AlertDescription>
          </Alert>
        ) : null}
        {justLinked && entra ? (
          <Alert>
            <AlertDescription>{t('linked')}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col">
            <span className="font-medium">{t('entra')}</span>
            <span className="text-sm text-muted-foreground" data-testid="entra-identity">
              {entra
                ? `${entra.emailAtLink ?? ''} · ${t('linkedAt', {
                    date: format.dateTime(new Date(entra.linkedAt), { dateStyle: 'medium' }),
                  })}`
                : t('notLinked')}
            </span>
          </div>
          {entra ? (
            <Button
              variant="outline"
              onClick={() => setConfirmUnlink(true)}
              disabled={!hasPassword || unlink.pending}
              title={hasPassword ? undefined : t('noPasswordHint')}
            >
              {t('unlink')}
            </Button>
          ) : (
            <Button onClick={() => void link.run({})} disabled={link.pending}>
              {t('link')}
            </Button>
          )}
        </div>
        {entra && !hasPassword ? (
          <p className="text-xs text-muted-foreground">{t('noPasswordHint')}</p>
        ) : null}
      </CardContent>
      <ConfirmDialog
        open={confirmUnlink}
        onOpenChange={setConfirmUnlink}
        destructive
        title={t('unlink')}
        description={t('unlinkConfirm')}
        confirmLabel={t('unlink')}
        onConfirm={async () => {
          const result = await unlink.run({});
          if (!result.ok) throw new Error(result.error.code);
        }}
      />
    </Card>
  );
}
