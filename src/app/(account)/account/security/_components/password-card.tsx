'use client';

import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormRootError } from '@/components/common/form';
import { useServerAction } from '@/components/common/use-server-action';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { changePasswordAction } from '../actions';
import { TextField, useIssueText } from './form-bits';

export function PasswordCard({
  hasPassword,
  changedAt,
}: {
  hasPassword: boolean;
  changedAt: string | null;
}) {
  const t = useTranslations('account.security.password');
  const tAccount = useTranslations('account');
  const format = useFormatter();
  const issueText = useIssueText();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const change = useServerAction(changePasswordAction, {
    successMessage: t('changed'),
    silentErrors: true,
    refreshOnSuccess: true,
    onSuccess: () => {
      setCurrent('');
      setNext('');
      setConfirm('');
    },
  });

  const currentError = issueText(change.error, 'currentPassword');
  const newError = issueText(change.error, 'newPassword') ?? issueText(change.error, 'password');

  return (
    <Card id="password">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>
          {hasPassword
            ? changedAt
              ? t('changedAt', {
                  date: format.dateTime(new Date(changedAt), { dateStyle: 'medium' }),
                })
              : t('never')
            : t('noPassword')}
        </CardDescription>
      </CardHeader>
      {hasPassword ? (
        <CardContent>
          <form
            className="grid gap-4 sm:max-w-md"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (next !== confirm) {
                setMismatch(true);
                return;
              }
              setMismatch(false);
              void change.run({ currentPassword: current, newPassword: next });
            }}
          >
            <TextField
              id="current-password"
              type="password"
              autoComplete="current-password"
              label={t('current')}
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              error={currentError}
              required
            />
            <TextField
              id="new-password"
              type="password"
              autoComplete="new-password"
              label={t('new')}
              value={next}
              onChange={(e) => setNext(e.target.value)}
              error={newError}
              hint={tAccount('passwordHint')}
              required
              maxLength={128}
            />
            <TextField
              id="confirm-new-password"
              type="password"
              autoComplete="new-password"
              label={t('confirm')}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              error={mismatch ? tAccount('issues.mismatch') : null}
              required
              maxLength={128}
            />
            {!currentError && !newError ? <FormRootError problem={change.error} /> : null}
            <div>
              <Button type="submit" disabled={change.pending || !current || !next}>
                {t('submit')}
              </Button>
            </div>
          </form>
        </CardContent>
      ) : null}
    </Card>
  );
}
