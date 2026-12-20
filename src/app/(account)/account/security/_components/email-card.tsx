'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormRootError } from '@/components/common/form';
import { useServerAction } from '@/components/common/use-server-action';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requestEmailChangeAction } from '../actions';
import { TextField, useIssueText } from './form-bits';

export function EmailCard({
  email,
  customer,
  mailConfigured,
}: {
  email: string;
  customer: string | null;
  mailConfigured: boolean;
}) {
  const t = useTranslations('account.security.profile');
  const issueText = useIssueText();
  const [next, setNext] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const request = useServerAction(requestEmailChangeAction, {
    successMessage: false,
    silentErrors: true,
    onSuccess: () => {
      setSentTo(next.trim().toLowerCase());
      setNext('');
    },
  });
  const fieldError = issueText(request.error, 'email');

  return (
    <Card id="email">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{t('current')}</dt>
          <dd data-testid="account-email">{email}</dd>
          {customer ? (
            <>
              <dt className="text-muted-foreground">{t('customer')}</dt>
              <dd>{customer}</dd>
            </>
          ) : null}
        </dl>
        {mailConfigured ? (
          <form
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
            onSubmit={(event) => {
              event.preventDefault();
              setSentTo(null);
              void request.run({ email: next.trim() });
            }}
          >
            <div className="flex-1">
              <TextField
                id="new-email"
                type="email"
                autoComplete="email"
                label={t('newEmail')}
                value={next}
                onChange={(e) => setNext(e.target.value)}
                error={fieldError}
                required
                maxLength={254}
              />
            </div>
            <Button type="submit" disabled={request.pending || !next}>
              {t('submit')}
            </Button>
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">{t('noSmtp')}</p>
        )}
        {sentTo ? (
          <p className="text-sm" role="status">
            {t('sent', { email: sentTo })}
          </p>
        ) : null}
        {!fieldError ? <FormRootError problem={request.error} /> : null}
      </CardContent>
    </Card>
  );
}
