'use client';
/** Passwort setzen per Einmal-Link (Einladung und Reset), AP-B3. */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormRootError } from '@/components/common/form';
import { useServerAction } from '@/components/common/use-server-action';
import { Button, buttonVariants } from '@/components/ui/button';
import type { LoginResult, SetPasswordInput } from '@/server/contracts/auth';
import type { ActionResult } from '@/server/contracts/problem';
import { TextField, useIssueText } from './form-bits';

type Mode = 'invite' | 'reset';

export function SetPasswordForm<R extends LoginResult | void>({
  mode,
  token,
  action,
}: {
  mode: Mode;
  token: string;
  action: (input: SetPasswordInput) => Promise<ActionResult<R>>;
}) {
  const t = useTranslations(mode === 'invite' ? 'account.invite' : 'account.reset');
  const tAccount = useTranslations('account');
  const tIssues = useTranslations('account.issues');
  const issueText = useIssueText();
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const [done, setDone] = useState(false);
  const submit = useServerAction(action, {
    successMessage: false,
    silentErrors: true,
    onSuccess: (result) => {
      if (mode === 'reset') {
        setDone(true);
        return;
      }
      const login = result as LoginResult;
      if (login.status === 'ok') router.replace(login.redirectTo);
      else if (login.status === 'mfa_setup_required')
        router.replace('/account/security?setup=totp');
      else router.replace('/login');
    },
  });

  if (done) {
    return (
      <div className="flex flex-col gap-4" data-testid="set-password-done">
        <p className="text-sm">{t('done')}</p>
        <Link href="/login" className={buttonVariants()}>
          {t('toLogin')}
        </Link>
      </div>
    );
  }

  const fieldIssue = issueText(submit.error, 'password');
  const rootProblem =
    submit.error && !submit.error.errors?.length && submit.error.code !== 'not_found'
      ? submit.error
      : null;

  if (submit.error?.code === 'not_found') {
    return <p className="text-sm text-destructive">{t('invalid')}</p>;
  }

  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (password !== confirm) {
          setMismatch(true);
          return;
        }
        setMismatch(false);
        void submit.run({ token, password });
      }}
    >
      <TextField
        id="new-password"
        type="password"
        autoComplete="new-password"
        label={t('password')}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={fieldIssue}
        hint={tAccount('passwordHint')}
        required
        maxLength={128}
      />
      <TextField
        id="confirm-password"
        type="password"
        autoComplete="new-password"
        label={t('confirm')}
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        error={mismatch ? tIssues('mismatch') : null}
        required
        maxLength={128}
      />
      <FormRootError problem={rootProblem} />
      <Button type="submit" disabled={submit.pending || !password}>
        {t('submit')}
      </Button>
    </form>
  );
}
