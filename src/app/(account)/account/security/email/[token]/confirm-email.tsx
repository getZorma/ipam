'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormRootError } from '@/components/common/form';
import { useServerAction } from '@/components/common/use-server-action';
import { Button, buttonVariants } from '@/components/ui/button';
import { confirmEmailChangeAction } from './actions';

/** Bestätigung per Klick – ein bloßer GET (z. B. Link-Vorschau im Mailprogramm) ändert nichts. */
export function ConfirmEmail({ token }: { token: string }) {
  const t = useTranslations('account.emailConfirm');
  const [done, setDone] = useState(false);
  const confirm = useServerAction(confirmEmailChangeAction, {
    successMessage: false,
    silentErrors: true,
    refreshOnSuccess: true,
    onSuccess: () => setDone(true),
  });
  if (done) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm" role="status">
          {t('done')}
        </p>
        <Link href="/account/security" className={buttonVariants({ variant: 'outline' })}>
          OK
        </Link>
      </div>
    );
  }
  if (confirm.error?.code === 'not_found') {
    return <p className="text-sm text-destructive">{t('invalid')}</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      <FormRootError problem={confirm.error} />
      <div>
        <Button onClick={() => void confirm.run({ token })} disabled={confirm.pending}>
          {t('submit')}
        </Button>
      </div>
    </div>
  );
}
