'use client';

import { Copy } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

/** Einmalige Anzeige der Recovery-Codes. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const t = useTranslations('account.security.totp');
  return (
    <Alert data-testid="recovery-codes">
      <AlertTitle>{t('recoveryTitle')}</AlertTitle>
      <AlertDescription className="flex flex-col gap-3">
        <p>{t('recoveryHint')}</p>
        <ul className="grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-sm text-foreground">
          {codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void navigator.clipboard?.writeText(codes.join('\n'));
              toast.success(t('copied'));
            }}
          >
            <Copy data-icon="inline-start" aria-hidden />
            {t('copy')}
          </Button>
          <Button type="button" size="sm" onClick={onDone}>
            {t('done')}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
