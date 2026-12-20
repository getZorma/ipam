'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormRootError } from '@/components/common/form';
import { useServerAction } from '@/components/common/use-server-action';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { requestPasswordResetAction } from '../actions';

export function ForgotForm() {
  const t = useTranslations('account.forgot');
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const submit = useServerAction(requestPasswordResetAction, {
    successMessage: false,
    silentErrors: true,
    onSuccess: () => setSent(true),
  });

  if (sent) {
    return (
      <p className="text-sm" role="status" data-testid="forgot-sent">
        {t('sent')}
      </p>
    );
  }
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit.run({ email: email.trim() });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="forgot-email">{t('email')}</Label>
        <Input
          id="forgot-email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          maxLength={254}
        />
      </div>
      <FormRootError problem={submit.error} />
      <Button type="submit" disabled={submit.pending || !email}>
        {t('submit')}
      </Button>
    </form>
  );
}
